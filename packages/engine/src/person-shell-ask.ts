export const START = "navvied-shell-start:", END = "navvied-shell-end";

const inTwo = (mark: string): string => `printf '%s%s' '${mark.slice(0, 8)}' '${mark.slice(8)}'`;
const OPENS = inTwo(START), CLOSES = inTwo(END);

const SHARED = `${OPENS}; printf 'path\\0PATH\\0%s\\0' "$PATH"`;

const BASH = `${SHARED}
for __nv_n in $(compgen -e); do printf 'exported\\0%s\\0%s\\0' "$__nv_n" "\${!__nv_n}"; done
compgen -a | while IFS= read -r __nv_n; do __nv_v=$(alias -- "$__nv_n"); __nv_v=\${__nv_v#*=}; eval "__nv_v=$__nv_v"; printf 'alias\\0%s\\0%s\\0' "$__nv_n" "$__nv_v"; done
for __nv_n in $(compgen -A function); do printf 'function\\0%s\\0' "$__nv_n"; declare -f -- "$__nv_n"; printf '\\0'; done
for __nv_n in $(compgen -v); do case "$__nv_n" in BASH*|FUNCNAME|GROUPS|DIRSTACK|PIPESTATUS|__nv_*|_) continue;; esac
  printf 'variable\\0%s\\0' "$__nv_n"; declare -p "$__nv_n" 2>/dev/null; printf '\\0'; done
${CLOSES}`;

const ZSH = `() { emulate -L zsh; zmodload zsh/parameter; local k v
${SHARED}
for k in \${(k)parameters[(R)*export*]}; do printf 'exported\\0%s\\0%s\\0' "$k" "\${(P)k}"; done
for k v in "\${(@kv)aliases}"; do printf 'alias\\0%s\\0%s\\0' "$k" "$v"; done
printf 'setup\\0fpath\\0fpath=(%s)\\0' "\${(j: :)\${(@q)fpath}}"
for k in \${(k)functions}; do printf 'function\\0%s\\0' "$k"; typeset -f -- "$k"; printf '\\0'; done
for k in \${(k)parameters}; do case "\${parameters[$k]}" in *special*|*readonly*|*export*|*hide*|*local*) continue;; esac
  printf 'variable\\0%s\\0' "$k"; typeset -p -- "$k" 2>/dev/null; printf '\\0'; done
${CLOSES}
}`;

const FISH = `${OPENS}; printf 'path\\0PATH\\0%s\\0' (string join : -- $PATH)
for n in (set -nx); printf 'exported\\0%s\\0%s\\0' $n (string join ' ' -- $$n | string collect); end
for n in (functions -n | string split ,)
  set -l from (functions -D -- $n)
  string match -q -- "$__fish_data_dir*" $from; and continue
  string match -q -- "embedded:*" $from; and continue
  printf 'function\\0%s\\0%s\\0' $n (functions -- $n | string collect)
end
${CLOSES}`;

export const QUESTIONS: Readonly<Record<string, string>> = { bash: BASH, zsh: ZSH, fish: FISH, ksh: `${SHARED}; ${CLOSES}` };

const TAKES_BACK = `  while IFS= read -r -d '' __nv_e; do
    __nv_n=\${__nv_e%%=*}
    case "$__nv_n" in _|SHLVL|PWD|OLDPWD|''|*[!A-Za-z0-9_]*) continue;; esac
    __nv_had="$__nv_had $__nv_n "
    [ "\${!__nv_n-}" = "\${__nv_e#*=}" ] || export "$__nv_n=\${__nv_e#*=}"
  done < "$__nv_out/env"
  for __nv_n in $(compgen -e); do case "$__nv_had" in *" $__nv_n "*) ;; *) case "$__nv_n" in _|SHLVL|PWD|OLDPWD) ;; *) unset "$__nv_n";; esac;; esac; done
  [ -s "$__nv_out/where" ] && cd "$(cat "$__nv_out/where")" 2>/dev/null`;

const HANDS_BACK_ZSH = `unalias -a; . "$NAVVIED_NAMES"; __nv_out=$NAVVIED_OUT; unset NAVVIED_NAMES NAVVIED_OUT; "$@"; __nv_code=$?
pwd > "$__nv_out/where"; zmodload zsh/parameter; for __nv_k in \${(k)parameters[(R)*export*]}; do printf "%s=%s\\0" "$__nv_k" "\${(P)__nv_k}"; done > "$__nv_out/env"; exit $__nv_code`;
const HANDS_BACK_FISH = `source $NAVVIED_NAMES; set -g __nv_out $NAVVIED_OUT; set -e NAVVIED_NAMES NAVVIED_OUT; $argv[1] $argv[2..]; set -g __nv_code $status
pwd > $__nv_out/where; for n in (set -nx); set -l by " "; string match -q "*PATH" $n; and set by ":"; printf "%s=%s\\0" $n (string join -- $by $$n | string collect); end > $__nv_out/env; exit $__nv_code`;

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export function bridge(shell: "zsh" | "fish", program: string, names: string): string {
  const [plain, script, self] = shell === "zsh" ? ["-f", HANDS_BACK_ZSH, " zsh"] : ["--private", HANDS_BACK_FISH, ""];
  return `__nv_own() {
  local __nv_out __nv_code __nv_e __nv_n __nv_had=
  __nv_out=$(mktemp -d "\${TMPDIR:-/tmp}/navvied-own.XXXXXX") || return 1
  NAVVIED_NAMES=${quoted(names)} NAVVIED_OUT=$__nv_out ${quoted(program)} ${plain} -c ${quoted(script)}${self} "$@"; __nv_code=$?
${TAKES_BACK}
  rm -rf "$__nv_out"
  return $__nv_code
}`;
}

export { quoted };
