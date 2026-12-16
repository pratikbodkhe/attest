function openNotes(storage) {
  const notes = JSON.parse(storage.getItem('notes') ?? '[]');
  return {
    add(text) {
      notes.push(text);
      storage.setItem('notes', JSON.stringify(notes));
    },
    screen: () =>
      notes.length ? ['Your notes', ...notes].join('\n') : 'No notes yet',
  };
}

module.exports = { openNotes };
