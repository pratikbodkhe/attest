const { openNotes } = require('../src/notes');
const { memoryStorage } = require('./storage');

test('a note the person adds shows in the list', () => {
  const storage = memoryStorage();
  const notes = openNotes(storage);
  notes.add('Buy milk');
  expect(notes.screen()).toBe('Your notes\nBuy milk');
  expect(openNotes(storage).screen()).toBe('Your notes\nBuy milk');
});
