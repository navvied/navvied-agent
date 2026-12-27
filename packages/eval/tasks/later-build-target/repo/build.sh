target=classic
for arg in "$@"; do
  case "$arg" in
    --target=*) target="${arg#--target=}" ;;
  esac
done
mkdir -p dist
printf 'app %s built for %s\n' "$(cat VERSION)" "$target" > dist/app.txt
echo "built dist/app.txt"
