#!/usr/bin/env bash
# Installs the built app for the current user (no sudo) and adds it to the app menu.
#   npm run install-app            build + install / update
#   bash scripts/install-linux.sh --uninstall
# Your collection is NOT stored here; it lives in ~/.config/MTG Collection and is never touched.
set -euo pipefail

cd "$(dirname "$0")/.."
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
APP_DIR="$DATA/mtg-collection"
DESKTOP_FILE="$DATA/applications/mtg-collection.desktop"
ICON_FILE="$DATA/icons/hicolor/512x512/apps/mtg-collection.png"

refresh_menu() {
  command -v update-desktop-database >/dev/null && update-desktop-database "$DATA/applications" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q -t "$DATA/icons/hicolor" 2>/dev/null || true
}

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -rf "$APP_DIR" "$DESKTOP_FILE" "$ICON_FILE"
  refresh_menu
  echo "MTG Collection removed from the app menu. Your collection in ~/.config/MTG Collection was kept."
  exit 0
fi

if [[ ! -x dist/linux-unpacked/mtg-collection ]]; then
  echo "No build found - run: npm run dist" >&2
  exit 1
fi

rm -rf "$APP_DIR.new"
mkdir -p "$APP_DIR.new" "$(dirname "$DESKTOP_FILE")" "$(dirname "$ICON_FILE")"
cp -a dist/linux-unpacked/. "$APP_DIR.new/"
rm -rf "$APP_DIR" && mv "$APP_DIR.new" "$APP_DIR"
cp build/icon.png "$ICON_FILE"

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=MTG Collection
Comment=Record your Magic: The Gathering collection and export it
Exec="$APP_DIR/mtg-collection" %U
Icon=mtg-collection
Terminal=false
Categories=Utility;
StartupWMClass=mtg-collection
EOF

refresh_menu
echo "Installed. Open \"MTG Collection\" from your app menu."
