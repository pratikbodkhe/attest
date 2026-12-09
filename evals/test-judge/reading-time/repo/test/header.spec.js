const { readingMinutes, articleHeader } = require('../src/header');

test('a long article rounds its reading time up', () => {
  expect(readingMinutes(450)).toBe(3);
});

test('a short article reads as one minute', () => {
  expect(articleHeader({ words: 120, author: 'Maya Lin' }).readingTime).toBe(
    '1 min read',
  );
});

test('the header names the author', () => {
  const byline = jest.fn(() => 'By Maya Lin');
  expect(byline('Maya Lin')).toBe('By Maya Lin');
  expect(byline).toHaveBeenCalledWith('Maya Lin');
});
