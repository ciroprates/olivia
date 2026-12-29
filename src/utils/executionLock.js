/**
 * Trava de execução única do Processamento.
 *
 * A HOM é apagada e reescrita a cada execução; duas execuções concorrentes
 * (ex.: clique duplo no frontend, ou API + CLI no mesmo processo)
 * interleavariam fetch/dedupe/escrita e poderiam gravar um lote parcial
 * ou misturado. A trava é por processo — o servidor roda uma instância só.
 */
let running = false;

class ExecutionInProgressError extends Error {
  constructor() {
    super('Já existe um Processamento em execução');
    this.name = 'ExecutionInProgressError';
    this.code = 'EXECUTION_IN_PROGRESS';
  }
}

function isExecutionRunning() {
  return running;
}

async function withExecutionLock(fn) {
  if (running) {
    throw new ExecutionInProgressError();
  }
  running = true;
  try {
    return await fn();
  } finally {
    running = false;
  }
}

module.exports = { withExecutionLock, isExecutionRunning, ExecutionInProgressError };
