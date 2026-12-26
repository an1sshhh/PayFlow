const Dotenv = require('dotenv-webpack');

module.exports = {
    // `--mode development` defaults devtool to 'eval', which wraps every one of
    // the ~2400 bundled modules in an eval() string: V8 cannot code-cache that
    // and it keeps all module sources resident. A server bundle has no use for
    // it. NOTE: do not switch the mode to production here without checking
    // process.env.NODE_ENV usage - dotenv-webpack bakes the .env value into the
    // bundle and the app compares it (e.g. 'PROD') at runtime.
    devtool: false,
    plugins: [
        new Dotenv()
    ],
    entry: {
        app: './app.js'
    },
    target: 'node',
    output: {
        path: __dirname + '/build',
        filename: '[name].js',
        chunkFilename: "[id].bundle.js"
    },
    module: {
        rules: [{
            test: /\.js$/,
            exclude: /node_modules/,
            loader: 'babel-loader'
        },
        {
            test: /\.node$/,
            use: 'null-loader'
        }]
    },
    resolve: {
        fallback: {
            "path": false,
            "fs": false,
            "crypto": false
        }
    },
    resolveLoader: {
        modules: [
            __dirname + '/node_modules'
        ]
    },
    node: {
        __dirname: true,
    },
    externals: {
        uws: "uws",
        yamlparser: "yamlparser",
        esbuild: "esbuild",
        "@swc/core": "@swc/core"
        // './config.js': 'require("./config.js")',
        // './config': 'require("./config.js")',
        // '../config.js': 'require("./config.js")'
    },
    optimization: {
        minimize: false,
    }
}