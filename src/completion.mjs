/** Static shell completions. The only inputs are the CLI's own option tables. */
import { COMMAND_FLAGS, UsageError } from './args.mjs';
import { COMPLEXITIES, TASK_TYPES } from './model.mjs';
import { safeText } from './safe-text.mjs';
import { SKILL_TARGETS } from './skill.mjs';

const shells = ['bash', 'zsh', 'fish'];
const commands = Object.keys(COMMAND_FLAGS);
const values = { type: TASK_TYPES, complexity: COMPLEXITIES, install: Object.keys(SKILL_TARGETS) };
const topics = { completion: shells, help: commands };

// Only literal words from the tables above belong in a shell program.
function word(value) {
  if (!/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('invalid completion word');
  return safeText(value);
}

function words(list) {
  return list.map(word).join(' ');
}

function bourne(zsh) {
  const cases = [];
  const options = [];
  for (const [command, flags] of Object.entries(COMMAND_FLAGS)) {
    const names = Object.keys(flags).map((name) => `--${word(name)}`);
    const choices = [...(topics[command] ?? []), ...names];
    options.push(`    ${word(command)}) choices=(${words(choices)}) ;;`);
    for (const [name, kind] of Object.entries(flags)) {
      if (kind !== 'string') continue;
      const result = values[name] ? `choices=(${words(values[name])})` : 'return 0';
      cases.push(`    ${word(command)}:--${word(name)}) ${result} ;;`);
    }
  }

  const before = zsh ? '${words[@]:1:$((CURRENT-2))}' : '${COMP_WORDS[@]:1:COMP_CWORD-1}';
  const current = zsh ? `  if [[ $PREFIX == --*=* ]]; then
    prev=\${PREFIX%%=*}
    compset -P '*='
  fi` : `  local cur="\${COMP_WORDS[COMP_CWORD]}" prefix=''
  if [[ $cur == --*=* ]]; then
    prev=\${cur%%=*}
    prefix="$prev="
    cur=\${cur#*=}
  elif [[ $cur == "=" ]]; then
    cur=''
  fi`;
  const finish = zsh ? `  compadd -- "\${choices[@]}"
}
compdef _pgs pgs poolguyswag` : `  for word in "\${choices[@]}"; do
    if [[ $word == "$cur"* ]]; then COMPREPLY+=("$prefix$word"); fi
  done
}
complete -F _pgs pgs poolguyswag`;

  return `_pgs() {
  local cmd='' prev='' word
  local -a choices
${zsh ? '' : '  COMPREPLY=()\n'}  for word in "${before}"; do
    [[ $word == -- ]] && return 0
    if [[ -z $cmd && $word != -* ]]; then cmd=$word; fi
    [[ $word == "=" ]] || prev=$word
  done
${current}
  case "$cmd:$prev" in
${cases.join('\n')}
    *) case "$cmd" in
    '') choices=(${words(commands)}) ;;
${options.join('\n')}
    *) return 0 ;;
    esac ;;
  esac
${finish}
`;
}

function fish() {
  const both = 'complete -c pgs -c poolguyswag -f';
  const lines = [`function __pgs_command
    set -l cmd
    for word in (commandline -opc)[2..-1]
        if test "$word" = --
            return 1
        end
        if not set -q cmd[1]; and not string match -q -- '-*' "$word"
            set cmd "$word"
        end
    end
    test "$cmd" = "$argv"
end`, both, `${both} -n '__pgs_command' -a '${words(commands)}'`];
  for (const [command, flags] of Object.entries(COMMAND_FLAGS)) {
    const base = `${both} -n '__pgs_command ${word(command)}'`;
    if (topics[command]) lines.push(`${base} -a '${words(topics[command])}'`);
    for (const [name, kind] of Object.entries(flags)) {
      const required = kind === 'string' ? ' -r' : '';
      const fixed = values[name] ? ` -a '${words(values[name])}'` : '';
      lines.push(`${base} -l ${word(name)}${required}${fixed}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function completionScript(args) {
  const [shell] = args;
  if (args.length !== 1 || !shells.includes(shell)) {
    throw new UsageError(`completion requires one shell: ${shells.join(', ')}`, 'completion');
  }
  return shell === 'fish' ? fish() : bourne(shell === 'zsh');
}
