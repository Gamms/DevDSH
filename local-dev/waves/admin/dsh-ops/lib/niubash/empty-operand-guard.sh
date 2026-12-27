# DevDSH guards file operations against empty paths.
# Niubash 1.5.0 / WinuxCmd 1.2.1 превращают операнд '' в текущий каталог: rm -rf "" удаляет его
# содержимое, cp -r "" копирует его в себя. Пустой операнд отклоняется до запуска команды;
# с непустыми аргументами команда вызывается как прежде.
__devdsh_refuse_empty_operand() {
  local __devdsh_name="$1" __devdsh_arg
  shift
  for __devdsh_arg in "$@"; do
    if [ -z "$__devdsh_arg" ]; then
      printf "%s: пустой операнд '' — команда не выполнена, файлы не изменены\n" "$__devdsh_name" >&2
      return 1
    fi
  done
  command "$__devdsh_name" "$@"
}
rm() { __devdsh_refuse_empty_operand rm "$@"; }
rmdir() { __devdsh_refuse_empty_operand rmdir "$@"; }
cp() { __devdsh_refuse_empty_operand cp "$@"; }
mv() { __devdsh_refuse_empty_operand mv "$@"; }
# NIU_ENV важнее BASH_ENV: прежний файл BASH_ENV подключается, как и без защиты.
if [ -n "${BASH_ENV-}" ] && [ -r "$BASH_ENV" ]; then . "$BASH_ENV"; fi
