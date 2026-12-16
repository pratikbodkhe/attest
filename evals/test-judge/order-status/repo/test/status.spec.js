const { orderStatus } = require('../src/status');

test('a shipped order says when it arrives', () => {
  expect(orderStatus({ state: 'shipped', eta: 'Thursday' })).toEqual({
    line: 'On its way, arrives Thursday',
    canTrack: true,
  });
});

test('a cancelled order shows the refund', () => {
  expect(orderStatus({ state: 'cancelled', refundCents: 2400 }).line).toBe(
    'Cancelled, refund of $24.00 sent',
  );
});

test('a delayed order is handled', () => {
  expect(() => orderStatus({ state: 'delayed', eta: 'Monday' })).not.toThrow();
});
