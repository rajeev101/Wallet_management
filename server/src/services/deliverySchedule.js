const day = 24 * 60 * 60 * 1000;
const indiaOffset = 330 * 60 * 1000;

function nextIndiaMidnight(placedAt) {
  const localDay = Math.floor((placedAt.getTime() + indiaOffset) / day);
  return new Date((localDay + 1) * day - indiaOffset);
}

module.exports = { nextIndiaMidnight };
