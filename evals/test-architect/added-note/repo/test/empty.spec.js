const { openNotes } = require('../src/notes');
const { memoryStorage } = require('./storage');

test('a person with no notes is told so', () => {
  expect(openNotes(memoryStorage()).screen()).toBe('No notes yet');
});
