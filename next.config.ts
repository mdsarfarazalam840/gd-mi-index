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
    webpack: (config, { isServer }) => {
        if (!isServer) {
            config.resolve = config.resolve || {};
            config.resolve.fallback = {
                ...config.resolve.fallback,
                fs: false,
                path: false,
                crypto: false,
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
