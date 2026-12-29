const { PluggyClient } = require('pluggy-sdk');
const { ACCOUNT_TYPES } = require('../constants');
const { determineStartDate } = require('../utils/csvUtils');

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class TransactionService {
  constructor(clientId, clientSecret) {
    this.client = new PluggyClient({
      clientId,
      clientSecret
    });
  }

  _adjustInstallmentDescription(description, installmentNumber, totalInstallments) {
    if (!description) return description;

    // Try to find pattern like "01/12" or "1/12" (meaning 1 of N) and replace it with current installment
    const totalStr = totalInstallments.toString();
    const currentStr = installmentNumber.toString();
    // Regex matches "1/Total" or "01/Total" with optional padding on Total
    const regex = new RegExp(`(?<!\\d)(0?)1\\/(0?${totalStr})\\b`);

    if (regex.test(description)) {
      return description.replace(regex, (match, prefix, totalPart) => {
        // Maintain zero padding if present and needed
        const newCurrent = (prefix === '0' && installmentNumber < 10) ? '0' + currentStr : currentStr;
        return `${newCurrent}/${totalPart}`;
      });
    }

    // Fallback: append suffix if not present
    const suffix = `${installmentNumber}/${totalInstallments}`;
    return description.includes(suffix) ? description : `${description} - ${suffix}`;
  }

  _normalizeInstallmentDescription(description, totalInstallments) {
    if (!description) return '';
    const total = totalInstallments.toString();
    const paddedTotal = total.length === 1 ? '0' + total : total;

    let normalized = description
      .replace(new RegExp(`\\s*-\\s*\\d{1,2}\\/${paddedTotal}$`), '')
      .replace(new RegExp(`\\s*-\\s*\\d{1,2}\\/${total}$`), '')
      .replace(new RegExp(`\\s+\\d{1,2}\\/${paddedTotal}\\b`), '')
      .replace(new RegExp(`\\s+\\d{1,2}\\/${total}\\b`), '')
      .replace(new RegExp(`(?<!\\d)\\d{1,2}\\/${paddedTotal}$`), '')
      .replace(new RegExp(`(?<!\\d)\\d{1,2}\\/${total}$`), '');

    return normalized.trim();
  }

  _getPurchaseKey(item) {
    const tx = item.transaction || item;
    const meta = tx.creditCardMetadata;
    const rawDesc = tx.descriptionRaw || tx.description || '';
    const normalized = this._normalizeInstallmentDescription(rawDesc, meta.totalInstallments);
    const bankName = item.bankName || '';
    // O valor NÃO entra na chave: parcelas reais da mesma compra podem vir
    // com centavos diferentes (taxas/arredondamento, ex.: R$ 63,04 e
    // R$ 63,05), e incluí-lo fazia a sintética não casar com a real do
    // mesmo número, gerando duplicata na HOM.
    // A data da compra (purchaseDate) entra: sem ela, duas compras
    // distintas do mesmo lojista, na mesma conta e com o mesmo nº de
    // parcelas colidiam, e as sintéticas de uma sumiam silenciosamente
    // quando a outra já tinha as parcelas reais (ex.: DROGARIAS PACHECO
    // 3x de R$ 111,69 e R$ 73,19). purchaseDate é igual em todas as
    // parcelas de uma compra; a sintética a herda via creditCardMetadata.
    // Ausente/inválida, cai para '' (comportamento anterior).
    const purchaseDate = this._normalizePurchaseDate(meta.purchaseDate);
    return `${bankName}|${tx.accountId || ''}|${meta.totalInstallments}|${purchaseDate}|${normalized}`;
  }

  _normalizePurchaseDate(purchaseDate) {
    if (!purchaseDate) return '';
    const parsed = new Date(purchaseDate);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toISOString().slice(0, 10);
  }

  /**
   * Cria transações futuras para compras parceladas que só retornaram a 1ª parcela
   * mantendo as mesmas informações de conta/banco, ajustando o número da parcela,
   * data (via formatter) e descrição.
   */
  createInstallmentTransactions(transactions) {
    // Pass 1: registrar parcelas reais existentes por compra
    const realInstallments = new Map();
    transactions.forEach(item => {
      const tx = item.transaction || item;
      const meta = tx.creditCardMetadata;
      if (!meta || !meta.totalInstallments || meta.totalInstallments <= 1) return;
      const key = this._getPurchaseKey(item);
      if (!realInstallments.has(key)) realInstallments.set(key, new Set());
      realInstallments.get(key).add(meta.installmentNumber);
    });

    // Pass 2: gerar sintéticas apenas para lacunas
    const synthetic = [];
    let discardedSynthetic = 0;

    transactions.forEach(item => {
      const tx = item.transaction || item;
      const meta = tx.creditCardMetadata;

      if (!meta || !meta.totalInstallments || meta.totalInstallments <= 1 || meta.installmentNumber !== 1) return;

      const key = this._getPurchaseKey(item);
      const existingNumbers = realInstallments.get(key) || new Set();

      for (let installmentNumber = 2; installmentNumber <= meta.totalInstallments; installmentNumber++) {
        if (existingNumbers.has(installmentNumber)) {
          // Já existe a parcela real desse número: a sintética é descartada.
          discardedSynthetic++;
          continue;
        }

        synthetic.push({
          ...item,
          transaction: {
            ...tx,
            id: 'synthetic-parcel-' + tx.id + '-' + installmentNumber + '/' + meta.totalInstallments,
            description: this._adjustInstallmentDescription(tx.description, installmentNumber, meta.totalInstallments),
            descriptionRaw: this._adjustInstallmentDescription(tx.descriptionRaw, installmentNumber, meta.totalInstallments),
            creditCardMetadata: { ...meta, installmentNumber }
          }
        });
      }
    });

    if (discardedSynthetic > 0) {
      console.log(`Descartadas ${discardedSynthetic} parcelas sintéticas que já existiam como reais`);
    }

    return [...transactions, ...synthetic];
  }

  /**
   * Atualiza um item e aguarda até que a atualização seja concluída
   * @param {string} itemId - ID do item a ser atualizado
   * @param {string} itemName - Nome do item para logs
   * @param {number} oneHourInMs - Tempo em milissegundos que define uma hora
   * @returns {Promise<Object|null>} O item atualizado ou null em caso de erro
   * @private
   */
  async _updateAndWaitForItem(itemId, itemName, oneHourInMs) {
    try {
      await this.client.updateItem(itemId);

      let item;
      do {
        // Aguarda alguns segundos antes da próxima requisição (para evitar erro 429)
        await sleep(2000);

        // Busca o status do item
        try {
          item = await this.client.fetchItem(itemId);
          console.log(`Item [${itemId} - ${itemName}] status: ${item.status}, status da execução: ${item.executionStatus}`);
        } catch (error) {
          console.error(`Erro ao verificar status do item ${itemId}:`, error.message);
          return null;
        }
      } while (item.status === 'UPDATING' || (item.updatedAt && (Date.now() - item.updatedAt) >= oneHourInMs));

      console.log(`Atualização do item=[${bank.id} - ${bankName}] realizada. Última atualização: ${item.updatedAt.toLocaleDateString()}.`);
      return item;
    } catch (error) {
      console.error(`Erro ao atualizar item ${itemId}:`, error.message);
      throw error;
    }
  }

  async fetchTransactions(banks, options = {}) {
    const { excludeCategories = null, startDate = null } = options;
    const allTransactions = [];
    const pageSize = 100; // Tamanho máximo de página da API


    for (const bank of banks) {
      let item;
      try {
        item = await this.client.fetchItem(bank.id);
      } catch (error) {
        console.error(`Erro ao buscar item do banco ${bank.id}:`, error.message);
        continue;
      }

      let bankName = bank.name;

      // Ensure we have a valid date in ISO 8601 format
      const effectiveStartDate = determineStartDate(startDate, item.updatedAt);

      const accountTypes = [ACCOUNT_TYPES.BANK, ACCOUNT_TYPES.CREDIT];

      for (const accountType of accountTypes) {
        let accountsResponse;
        try {
          accountsResponse = await this.client.fetchAccounts(bank.id, accountType);
        } catch (error) {
          console.error(`Erro ao buscar contas do tipo ${accountType} para o banco ${bank.id}:`, error.message);
          continue;
        }

        for (const account of accountsResponse.results) {
          let page = 1;
          let hasMore = true;
          let accountTransactionsCount = 0;

          while (hasMore) {
            let transactions;
            try {
              transactions = await this.client.fetchTransactions(account.id, {
                from: effectiveStartDate,
                page,
                pageSize
              });
            } catch (error) {
              console.error(`Erro ao buscar transações da conta ${account.id}, página ${page}:`, error.message);
              hasMore = false;
              continue;
            }

            transactions.results.forEach(transaction => {
              const category = transaction.category;
              const shouldExclude = excludeCategories && category && excludeCategories.includes(category);

              if (!shouldExclude) {
                allTransactions.push({
                  transaction,
                  account,
                  bankName,
                  accountType
                });
              }
              accountTransactionsCount++;
            });

            hasMore = transactions.page < transactions.totalPages;
            page++;
          }

          console.log(`Recuperadas ${accountTransactionsCount} transações da conta ${account.name} do tipo ${accountType} do(a) ${bank.owner} a partir da data ${effectiveStartDate}. Última atualização: ${item.updatedAt.toLocaleDateString()}.`);
        }
      }
    }

    console.log(`Recuperadas um total de ${allTransactions.length} transações`);
    return allTransactions;
  }



  async fetchTransactionById(transactionId) {
    try {
      const transaction = await this.client.fetchTransaction(transactionId);
      return transaction;
    } catch (error) {
      console.error(`Erro ao buscar transação ${transactionId}:`, error.message);
      throw error;
    }
  }

  /**
   * Deduplica por tx.id (identidade estável da Pluggy). A chave antiga
   * conta+valor+data+descrição apagava compra repetida legítima (mesmo
   * valor/data/descrição, IDs diferentes) e não pegava duplicata com
   * centavos diferentes. Compra repetida com IDs distintos sobrevive;
   * o mesmo ID repetido fica só com a versão mais recente (updatedAt),
   * logando quando os campos divergem entre as cópias.
   */
  async deduplicateTransactions(items) {
    const bestByKey = new Map();
    const allByKey = new Map();

    for (const item of items) {
      const tx = item.transaction || item;
      if (!tx) continue;

      let key;
      if (tx.id) {
        key = `id:${tx.id}`;
      } else {
        // Sem ID não há identidade estável: cai para a chave composta
        // antiga só para não duplicar o mesmo lançamento sem ID.
        const dateVal = tx.date?.toISOString
          ? tx.date.toISOString().slice(0, 10)
          : (typeof tx.date === 'string' ? tx.date.slice(0, 10) : '');
        key = ['sem-id', tx.accountId, tx.amount, dateVal, (tx.descriptionRaw || tx.description || '')].join('|');
        console.warn(`Transação sem tx.id deduplicada pela chave composta: ${key}`);
      }

      if (!allByKey.has(key)) allByKey.set(key, []);
      allByKey.get(key).push(item);

      const existing = bestByKey.get(key);
      if (!existing) {
        bestByKey.set(key, item);
      } else {
        const existingTx = existing.transaction || existing;
        if (tx.id) {
          const divergent = ['accountId', 'amount', 'description', 'descriptionRaw']
            .filter(field => String(existingTx[field] ?? '') !== String(tx[field] ?? ''));
          const existingDate = existingTx.date ? new Date(existingTx.date).toISOString() : '';
          const currentDate = tx.date ? new Date(tx.date).toISOString() : '';
          if (existingDate !== currentDate) divergent.push('date');
          if (divergent.length > 0) {
            console.warn(`tx.id repetido com campos divergentes (${divergent.join(', ')}): ${tx.id}`);
          }
        }
        const currentUpdated = new Date(tx.updatedAt || 0);
        const existingUpdated = new Date(existingTx?.updatedAt || 0);
        if (currentUpdated > existingUpdated) {
          bestByKey.set(key, item);
        }
      }
    }

    const result = Array.from(bestByKey.values());
    const removed = [];
    for (const [key, list] of allByKey.entries()) {
      const best = bestByKey.get(key);
      for (const it of list) {
        if (it !== best) removed.push(it);
      }
    }

    console.log(`Deduplicadas ${removed.length} transações`);
    return { result, removed };
  }

  /**
   * Aborta se houver Id repetido no lote final. Deve ser chamado antes de
   * qualquer escrita destrutiva na HOM: se o lote está inconsistente, a
   * HOM anterior fica intacta.
   */
  assertUniqueTransactionIds(items) {
    const seen = new Set();
    const duplicated = new Set();
    for (const item of items) {
      const tx = item.transaction || item;
      const id = tx && tx.id;
      if (!id) continue;
      if (seen.has(id)) duplicated.add(id);
      seen.add(id);
    }
    if (duplicated.size > 0) {
      throw new Error(`Id repetido no lote, gravação abortada: ${[...duplicated].join(', ')}`);
    }
  }

}

module.exports = TransactionService;
