set -eu

cd ../../vendor/vscode

# Build vscode
node --max-old-space-size=30000 ./node_modules/gulp/bin/gulp.js vscode-web-min

# Move the output assets to the assets directory for the `quick-edit` Worker
mv ../vscode-web ../../packages/quick-edit/web/assets

cd ../../packages/quick-edit

pnpm esbuild editor-files/workbench.ts --outfile=web/assets/workbench.js

cp editor-files/workbench.html web/assets

# Stage only the files VS Code loads so Vite's public directory does not include
# extension source files or node_modules.
pnpm --filter quick-edit-extension run package-web
rm -rf web/quick-edit-extension web/solarflare-theme
mkdir -p web/quick-edit-extension/dist web/solarflare-theme/themes
cp ../quick-edit-extension/package.json web/quick-edit-extension/
# Keep the editor in sync with watch-web rebuilds of the extension.
ln -s ../../../../quick-edit-extension/dist/extension.js web/quick-edit-extension/dist/extension.js
cp ../solarflare-theme/package.json web/solarflare-theme/
cp ../solarflare-theme/themes/*.json web/solarflare-theme/themes/
