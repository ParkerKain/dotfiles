# Start `claude` and `codex` with the skills of the app this shell runs in.
#
# The kit's `agent-surface` says where a session runs (roam, herdr or terminal) and prints the flags that turn on
# that app's plugin. Herdr sessions get parker-herdr and a terminal gets neither. Pi Roam starts its own sessions,
# so this leaves a Roam shell alone. Without agent-surface (Omarchy) both commands run unchanged.
#
# In Herdr, Codex also runs without its shared daemon. With the daemon, Codex runs its hooks and
# shell commands outside the Herdr terminal, so they can't see HC_TERMINAL_ID: hc can't
# nest its children and the kit's herdr-delegate hook can't route subagents to panes
# (`hc --skill`: "Codex must run with --no-daemon"). Covers typed commands and the session
# launcher, which starts agents through `zsh -lic`.
_agent_on_surface() { # _agent_on_surface claude|codex <args...>
  local agent=$1 where; shift
  local -a flags marks
  where=$(command agent-surface get surface 2>/dev/null)
  if [[ $where == (herdr|terminal) ]]; then
    # A caller that passes its own --settings (herdr-delegate) already chose the plugins.
    if [[ $agent != claude || ( ${@[(Ie)--settings]} -eq 0 && -z ${(M)@:#--settings=*} ) ]]; then
      flags=("${(@f)$(command agent-surface flags $agent --surface $where 2>/dev/null)}")
      flags=(${flags:#})
    fi
    marks=("${(@f)$(command agent-surface env $agent --surface $where 2>/dev/null)}")
    command env "${(@)marks:#}" $agent "${flags[@]}" "$@"
  else
    command $agent "$@"
  fi
}

claude() {
  case "${1-}" in
    # Subcommands take their own flags and start no session.
    accept-program|agents|attach|auth|auto-mode|doctor|gateway|import|install|kill|logs|mcp|plugin|plugins|purge|respawn|rm|setup-token|stop|ultrareview|update|upgrade)
      command claude "$@" ;;
    *) _agent_on_surface claude "$@" ;;
  esac
}

codex() {
  case "${1-}" in
    login|logout|mcp|plugin|features|update|doctor|completion) command codex "$@"; return ;;
  esac
  if [[ -n "${HC_TERMINAL_SOCKET-}" && ${@[(Ie)--no-daemon]} -eq 0 ]]; then
    _agent_on_surface codex --no-daemon "$@"
  else
    _agent_on_surface codex "$@"
  fi
}
