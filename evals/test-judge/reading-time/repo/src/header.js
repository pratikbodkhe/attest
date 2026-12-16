const WORDS_PER_MINUTE = 200;

function readingMinutes(words) {
  return Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
}

function articleHeader({ words, author }) {
  return {
    readingTime: `${readingMinutes(words)} min read`,
    byline: `By ${author}`,
  };
}

module.exports = { readingMinutes, articleHeader };
