const { inboxTab } = require('../src/inbox');

test('the badge shows the unread count', () => {
  expect(inboxTab(3)).toEqual({ label: 'Inbox', badge: '3' });
});

test('a big inbox still shows a badge', () => {
  expect(inboxTab(150).badge).toBeTruthy();
});

test('an empty inbox has no badge', () => {
  expect(inboxTab(0).badge).toBeNull();
});
