import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite-plus';

const ENTRIES = {
    'background/script': 'background/script.ts',
    'discord/script': 'discord/script.ts',
    'holodex/page': 'sources/holodex/page.ts',
    'holodex/script': 'sources/holodex/script.ts',
    'spwn/script': 'sources/spwn/script.ts',
    'youtube/script': 'sources/youtube/script.ts',
    popup: 'popup/index.html',
} as const;

type EntryName = keyof typeof ENTRIES;

function isEntryName(value: string): value is EntryName {
    return value in ENTRIES;
}

function singleChunkBuild(): Plugin {
    return {
        name: 'single-chunk-build-guard',
        generateBundle(_options, bundle) {
            const chunkCount = Object.values(bundle).filter(
                (output) => output.type === 'chunk',
            ).length;

            if (chunkCount > 1) {
                throw new Error(
                    `${chunkCount} entries were built at once, so rolldown ` +
                        'emitted a shared chunk that the classic content ' +
                        'scripts cannot import. Run "npm run build", which ' +
                        'builds one entry per pass.',
                );
            }
        },
    };
}

export default defineConfig(() => {
    // Set by each `build:<entry>` script. Every tool that only reads this
    // config (editors, `vp check`) leaves it unset and must not be made to
    // fail: it falls back to listing every entry, which `singleChunkBuild`
    // then refuses to actually build.
    const requested = process.env.BUILD_ENTRY;
    const entry =
        requested !== undefined && isEntryName(requested) ? requested : null;

    return {
        root: 'src',
        base: '/',
        publicDir: entry === 'popup' ? '../public' : false,
        plugins: [react(), tailwindcss(), singleChunkBuild()],
        lint: {
            rules: {
                'typescript/no-floating-promises': 'off',
                'typescript/no-non-null-assertion': 'error',
                'typescript/no-unnecessary-type-assertion': 'error',
                'eslint/no-unused-vars': ['error', { args: 'after-used' }],
                'eslint/max-depth': ['error', 4],
                // `typescript/no-unnecessary-condition` stays off, after being
                // measured three times: 28 findings, then 6 once
                // `noUncheckedIndexedAccess` made the index types honest, then
                // 3 once the messaging response type admitted `undefined`, a
                // `documentElement` guard the DOM types call dead was dropped,
                // and `isRegistryState` stopped claiming fields it had not
                // verified.
                //
                // The last 3 are the rule misfiring, not code to delete:
                // `badges.ts` awaits while another call sets a module-scope
                // flag it later reads, and `document.querySelector` is modelled
                // as non-null. Acting on them would remove working guards, and
                // suppressing each site adds more noise than signal.
                //
                // `import/no-duplicates` resolves as a rule name but never
                // fires under this setup, so it would be dead configuration.
            },
            options: {
                typeAware: true,
                typeCheck: true,
            },
        },
        fmt: {
            printWidth: 80,
            tabWidth: 4,
            singleQuote: true,
            trailingComma: 'all',
        },
        build: {
            outDir: '../dist',
            emptyOutDir: false,
            assetsDir: 'popup/assets',
            // Console stacks are the primary debugging tool for this
            // extension, and the content scripts are classic scripts, so each
            // entry needs its own map. `.map` files are inert at runtime and
            // are not chunks, so `singleChunkBuild` is unaffected.
            sourcemap: true,
            rolldownOptions: {
                input:
                    entry === null
                        ? { ...ENTRIES }
                        : { [entry]: ENTRIES[entry] },
                output: {
                    format: 'es',
                    // The main-world half of a source shares its global scope
                    // with the page, so every declaration the bundle emits -
                    // including the inlined helper modules - has to stay inside
                    // a closure. An IIFE in the entry file is not enough:
                    // rolldown hoists the inlined modules above it.
                    ...(entry === 'holodex/page'
                        ? { intro: '(() => {', outro: '})();' }
                        : {}),
                    entryFileNames: (chunk) => {
                        const facadeModuleId = chunk.facadeModuleId;

                        // Source scripts live in `sources/<source>/` and build
                        // to `<source>/<name>.js`. `page.ts` is the main-world
                        // half of a source that needs two content scripts.
                        const sourceMatch = facadeModuleId?.match(
                            /\/sources\/([^/]+)\/(script|page)\.ts$/,
                        );
                        const sourceDirectory = sourceMatch?.[1];
                        const sourceFile = sourceMatch?.[2];

                        if (sourceDirectory && sourceFile) {
                            return `${sourceDirectory}/${sourceFile}.js`;
                        }

                        const isScriptDirectory = [
                            'background',
                            'discord',
                        ].find((directory) =>
                            facadeModuleId?.endsWith(`/${directory}/script.ts`),
                        );

                        return isScriptDirectory
                            ? `${isScriptDirectory}/script.js`
                            : 'popup/assets/[name]-[hash].js';
                    },
                    assetFileNames: 'popup/assets/[name]-[hash][extname]',
                },
            },
        },
    };
});
