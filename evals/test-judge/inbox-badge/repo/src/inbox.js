function inboxTab(unread) {
  const badge = unread === 0 ? null : unread > 99 ? '99+' : String(unread);
  return { label: 'Inbox', badge };
}

module.exports = { inboxTab };
