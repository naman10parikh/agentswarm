#!/usr/bin/env bash
# parse-yaml.sh — Extract values from swarm.yaml using python3 (available on macOS + Linux)
# Usage: source parse-yaml.sh; parse_yaml "path/to/swarm.yaml"

parse_yaml_value() {
  local file="$1" key="$2" default="${3:-}"
  python3 -c "
import yaml, sys
file, key, default = sys.argv[1:]  # passed as arguments, so a quote in a path is never read as Python
try:
    with open(file) as f: d = yaml.safe_load(f)
    keys = key.split('.')
    v = d
    for k in keys:
        if isinstance(v, list):
            v = v[int(k)]
        else:
            v = v[k]
    print(v if v is not None else default)
except Exception:
    print(default)
" "$file" "$key" "$default" 2>/dev/null
}

parse_yaml_list_len() {
  local file="$1" key="$2"
  python3 -c "
import yaml, sys
try:
    with open(sys.argv[1]) as f: d = yaml.safe_load(f)
    keys = sys.argv[2].split('.')
    v = d
    for k in keys:
        if isinstance(v, list):
            v = v[int(k)]
        else:
            v = v[k]
    print(len(v) if isinstance(v, list) else 0)
except Exception:
    print(0)
" "$file" "$key" 2>/dev/null
}

# YAML reads a role 1.10 as the number 1.1, but its DONE line says 1.10. So a role name that is a number, here and in
# depends_on, is replaced by the text the file holds, as loader.ts does.
NAMES_AS_WRITTEN='
def names_as_written(d, path):
    vps = d.get("vps") if isinstance(d, dict) else None
    vps = [vp if isinstance(vp, dict) else {} for vp in vps] if isinstance(vps, list) else []
    deps = [vp["depends_on"] if isinstance(vp.get("depends_on"), list) else [] for vp in vps]
    number = lambda name: isinstance(name, (int, float))
    if any(number(name) for vp, names in zip(vps, deps) for name in [vp.get("role"), *names]):
        with open(path) as f: written = yaml.load(f, Loader=yaml.BaseLoader)["vps"]
        for vp, names, text in zip(vps, deps, written):
            if number(vp.get("role")): vp["role"] = text["role"]
            for n, name in enumerate(names):
                if number(name): names[n] = text["depends_on"][n]
    return d
'

# Full VP extraction: returns JSON array of VPs
parse_vps_json() {
  local file="$1"
  python3 -c "$NAMES_AS_WRITTEN
import yaml, json, sys
with open(sys.argv[1]) as f: d = names_as_written(yaml.safe_load(f), sys.argv[1])
vps = d.get('vps', [])
result = []
for i, vp in enumerate(vps):
    result.append({
        'index': i,
        'role': vp.get('role', f'VP {i}'),
        'pane': vp.get('pane', i + 1),
        'prompt': vp.get('prompt', '').strip(),
        'model': vp.get('model') or '',
        'workdir': vp.get('workdir', '.'),
        'depends_on': [str(dep) for dep in vp.get('depends_on') or []],  # YAML reads a role such as 1 as a number
        'outputs': vp.get('outputs', []),
    })
print(json.dumps(result))
" "$file" 2>/dev/null
}

# Validate a swarm.yaml file
validate_yaml() {
  local file="$1"
  local errors=0

  if [ ! -f "$file" ]; then
    echo "ERROR: File not found: $file"
    return 1
  fi

  # Check python3 + pyyaml
  if ! python3 -c "import yaml" 2>/dev/null; then
    echo "ERROR: python3 with PyYAML is required. Install: pip3 install pyyaml"
    return 1
  fi

  local valid
  valid=$(python3 -c "$NAMES_AS_WRITTEN
import yaml, sys, json
try:
    with open(sys.argv[1]) as f: d = names_as_written(yaml.safe_load(f), sys.argv[1])
    errors = []
    if not isinstance(d, dict): d = {}  # an empty file reads as None
    if not isinstance(d.get('swarm'), dict): errors.append('Missing top-level \"swarm\" key')
    else:
        if 'name' not in d['swarm']: errors.append('swarm.name is required')
        # The same rules as loader.ts: tmux runs #(...) in a name, and renames a session that holds . or :
        session = str(d['swarm'].get('session'))
        if 'session' not in d['swarm']: errors.append('swarm.session is required')
        elif any(c in session for c in ('\"', '\$', '\`', '\\\\', '#(', '#{')):
            errors.append('swarm.session must not contain \", \$, \`, \\\\, #( or #{')
        elif any(c in session for c in '.:/'):
            errors.append('swarm.session must not contain a dot, a colon or a slash')
        import re
        for key in ('poll_interval', 'max_runtime', 'idle_timeout'):  # max_runtime reaches awk, the others sleep and [ -gt ]
            value = d['swarm'].get(key)
            if value is not None and not (re.fullmatch('[0-9]+([.][0-9]+)?', str(value)) and float(value) > 0):
                errors.append(f'swarm.{key} must be a number above 0, with no unit')
            elif key == 'poll_interval' and value is not None and float(value) * 1000 >= 2 ** 31:
                errors.append('swarm.poll_interval is in seconds and can be at most 2147483 (24 days)')
    if not isinstance(d.get('ceo'), dict): errors.append('Missing \"ceo\" key')
    else:
        if 'prompt' not in d['ceo']: errors.append('ceo.prompt is required')
    if 'vps' not in d: errors.append('Missing \"vps\" key')
    elif not isinstance(d['vps'], list): errors.append('\"vps\" must be a list')
    elif len(d['vps']) == 0: errors.append('\"vps\" list is empty')
    else:
        roles = set()
        d['vps'] = [vp if isinstance(vp, dict) else {} for vp in d['vps']]  # a dash with nothing after it reads as None
        for i, vp in enumerate(d['vps']):
            if vp.get('role') is None or isinstance(vp['role'], (dict, list)): errors.append(f'vps[{i}].role is required')
            elif vp['role'] in roles: errors.append(f'Duplicate role: {vp[\"role\"]}')
            else: roles.add(vp['role'])
            if not isinstance(vp.get('prompt'), str) or not vp['prompt'].strip(): errors.append(f'vps[{i}].prompt is required, as text')
            deps = vp.get('depends_on') or []
            if not isinstance(deps, list):
                errors.append(f'vps[{i}].depends_on must be a list of role names')
                deps = []
            for dep in deps:
                if dep not in [v.get('role') for v in d['vps']]:  # a forward reference is fine, a missing role is not
                    errors.append(f'{vp.get(\"role\")} depends_on \"{dep}\" which is not a defined role')
    if not errors:
        # Take out every role that can start until no more can: the roles left over wait on each other (as in loader.ts).
        waiting = {vp['role']: vp.get('depends_on') or [] for vp in d['vps']}
        ready = True
        while ready:
            ready = [role for role, deps in waiting.items() if not any(dep in waiting for dep in deps)]
            for role in ready: del waiting[role]
        if waiting:
            errors.append('depends_on goes in a circle, so these roles can never start: ' + ', '.join(map(str, waiting)))
    if errors:
        for e in errors: print(f'ERROR: {e}')
        sys.exit(1)
    else:
        print('OK')
except yaml.YAMLError as e:
    print(f'ERROR: Invalid YAML: {e}')
    sys.exit(1)
" "$file" 2>&1)

  echo "$valid"
  [[ "$valid" == "OK" ]]
}
