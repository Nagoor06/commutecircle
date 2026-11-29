const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// Bundle the website’s city illustrations, place lookup and shared booking logic in the APK.
config.watchFolders.push(path.resolve(__dirname, '../../services/api/app/studio'));
config.resolver.nodeModulesPaths = [...config.resolver.nodeModulesPaths, path.join(__dirname, 'node_modules')];
module.exports = config;
