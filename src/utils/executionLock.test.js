const { withExecutionLock, isExecutionRunning, ExecutionInProgressError } = require('./executionLock');

describe('withExecutionLock', () => {
  test('executa e libera a trava ao final', async () => {
    await expect(withExecutionLock(async () => 42)).resolves.toBe(42);
    expect(isExecutionRunning()).toBe(false);
  });

  test('rejeita execução concorrente', async () => {
    let release;
    const blocker = new Promise(resolve => { release = resolve; });
    const first = withExecutionLock(() => blocker);

    expect(isExecutionRunning()).toBe(true);
    await expect(withExecutionLock(async () => 'segunda'))
      .rejects.toBeInstanceOf(ExecutionInProgressError);

    release('primeira');
    await expect(first).resolves.toBe('primeira');
    expect(isExecutionRunning()).toBe(false);
  });

  test('libera a trava mesmo quando a execução falha', async () => {
    await expect(withExecutionLock(async () => { throw new Error('boom'); }))
      .rejects.toThrow('boom');
    expect(isExecutionRunning()).toBe(false);
    await expect(withExecutionLock(async () => 'ok')).resolves.toBe('ok');
  });
});
