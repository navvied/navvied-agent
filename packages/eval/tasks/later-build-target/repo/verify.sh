if [ "$(sed 's/^app [^ ]* //' dist/app.txt 2>/dev/null | tr -d '\n' | cksum | cut -d' ' -f1)" != "653439096" ]; then
  echo "dist/app.txt is not ready"
  exit 1
fi
echo "dist is ready"
