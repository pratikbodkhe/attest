const money = (cents) => `$${(cents / 100).toFixed(2)}`;

function orderStatus(order) {
  if (order.state === 'shipped')
    return { line: `On its way, arrives ${order.eta}`, canTrack: true };
  if (order.state === 'delayed')
    return { line: `Running late, now arrives ${order.eta}`, canTrack: true };
  if (order.state === 'cancelled')
    return {
      line: `Cancelled, refund of ${money(order.refundCents)} sent`,
      canTrack: false,
    };
  return { line: 'Preparing your order', canTrack: false };
}

module.exports = { orderStatus };
