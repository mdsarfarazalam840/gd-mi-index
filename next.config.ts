import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    reactStrictMode: true,
    images: {
        remotePatterns: [
            {
                protocol: 'https',
                hostname: 'drive.google.com',
            },
            {
                protocol: 'https',
                hostname: 'lh3.googleusercontent.com',
            },
        ],
        formats: ['image/avif', 'image/webp'],
    },
    webpack: (config, { isServer, dev }) => {
        if (!isServer) {
            config.resolve = config.resolve || {};
            config.resolve.fallback = {
                ...config.resolve.fallback,
                fs: false,
                path: false,
                crypto: false,
            };
        }
        // movi-player embeds a wasm binary as a JS string containing raw bytes
        // (backticks, `\0` sequences). SWC's minifier re-encodes that string as
        // a template literal, which is a syntax error in the browser ("Octal
        // escape sequences are not allowed in template strings") and breaks
        // playback with a ChunkLoadError. Swap the JS minimizer for Terser,
        // which keeps the string a plain quoted literal. CSS stays minified.
        // Next's minimizer array is [JS (SWC), CSS (PostCSS)].
        if (!dev && !isServer && Array.isArray(config.optimization?.minimizer)) {
            const terser = require('next/dist/compiled/terser');
            const minimizers = config.optimization.minimizer;
            minimizers[0] = (compiler: any) => {
                compiler.hooks.compilation.tap('TerserMinimizer', (compilation: any) => {
                    const { Compilation, sources } = compiler.webpack;
                    compilation.hooks.processAssets.tap(
                        {
                            name: 'TerserMinimizer',
                            stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE,
                        },
                        async () => {
                            await Promise.all(
                                Object.keys(compilation.assets)
                                    .filter((name) => name.endsWith('.js'))
                                    .map(async (name) => {
                                        const asset = compilation.assets[name];
                                        const code = asset.source().toString();
                                        const result = await terser.minify(code, {
                                            compress: true,
                                            mangle: true,
                                            format: { comments: false },
                                        });
                                        if (result.code) {
                                            compilation.updateAsset(name, new sources.RawSource(result.code));
                                        }
                                    })
                            );
                        }
                    );
                });
            };
        }
        config.module = config.module || { rules: [] };
        config.module.rules = config.module.rules || [];
        config.module.rules.push({
            test: /\.wasm$/,
            type: 'asset/resource',
        });
        return config;
    },
    async headers() {
        // Restrict cross-origin API access to a single configured origin.
        // Defaults to same-origin only (no ACAO header emitted) when
        // ALLOWED_ORIGIN is unset, rather than the previous `*`.
        const allowedOrigin = process.env.ALLOWED_ORIGIN;

        const corsHeaders = [
            { key: 'Access-Control-Allow-Methods', value: 'GET,HEAD,POST,OPTIONS' },
            { key: 'Access-Control-Allow-Headers', value: 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Range' },
            { key: 'Access-Control-Expose-Headers', value: 'Content-Range, Content-Length, Accept-Ranges' },
        ];

        if (allowedOrigin) {
            corsHeaders.push(
                { key: 'Access-Control-Allow-Origin', value: allowedOrigin },
                { key: 'Access-Control-Allow-Credentials', value: 'true' },
                { key: 'Vary', value: 'Origin' },
            );
        }

        return [
            {
                source: '/api/:path*',
                headers: corsHeaders,
            },
        ];
    },
};

export default nextConfig;
