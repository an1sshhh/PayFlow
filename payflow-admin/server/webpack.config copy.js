let CopyWebpackPlugin = require('copy-webpack-plugin');

module.exports = {
  entry: {
    server: './app.js'
  },
  target: 'node',
  output: {
    path: __dirname + '/build',
    filename: '[name].js',
    chunkFilename: "[id].bundle.js"
  },
  node: {
    __dirname: false,
  },
  module: {
    rules: [
      {
        test: /\.js$/,
        exclude: /node_modules/,
        loader: 'babel-loader'
      }
    ]
  },
  resolveLoader: {
    modules: [
      __dirname + '/node_modules'
    ]
  },
  plugins: [

  ],
  externals: {
    './config.js': 'require("./config.js")',
    '../../config.js': 'require("./config.js")',
    '../config.js': 'require("./config.js")',
  },
  optimization: {
    minimize: false,
  }
}