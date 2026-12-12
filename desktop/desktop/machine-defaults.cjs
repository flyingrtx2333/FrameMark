module.exports = process.platform === 'darwin'
  ? require('./machine-defaults.mac.cjs')
  : { encodeHost: '', renderHost: '' }
