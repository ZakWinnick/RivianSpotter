const M = require('../js/location-model.js');
const {renderFeed} = require('../js/location-update-feed.js');

module.exports = {
  renderFeed: feed => renderFeed(M, feed) + '<script defer src="/js/updates.js"></script>'
};
