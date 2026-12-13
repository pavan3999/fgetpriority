#!/system/bin/sh
# Sourced by post-fs-data.sh, service.sh and watcher.sh. Never exits the caller.

FGP_STORE=${FGP_STORE:-/data/adb/fgetpriority}
FGP_CONTRACT=${FGP_CONTRACT:-/data/adb/cq_uid_seccomp/lkm-rules}
FGP_DEVICE=${FGP_DEVICE:-/dev/fgetpriority}
FGP_CTL=${FGP_CTL:-$MODDIR/fgpctl}
FGP_KO=${FGP_KO:-$MODDIR/ko/fgetpriority.ko}
FGP_HMA=${FGP_HMA:-$MODDIR/fgp-hma}
FGP_HMA_RULES=${FGP_HMA_RULES:-$FGP_STORE/hma.rules}
FGP_LOG=${FGP_LOG:-$FGP_STORE/load.log}
FGP_MODULES=${FGP_MODULES:-/proc/modules}
PATH=/data/adb/ksu/bin:$PATH

fgp_log() {
	mkdir -p "$FGP_STORE" 2>/dev/null
	printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || printf '?')" "$*" >>"$FGP_LOG" 2>/dev/null
}

fgp_loaded() {
	grep -q '^fgetpriority ' "$FGP_MODULES" 2>/dev/null
}

# Newest HMA-OSS config directory; empty when HMA-OSS has not written one.
fgp_find_hma_config() {
	best=
	best_time=-1
	for dir in /data/misc/hide_my_applist* /data/system/hide_my_applist*; do
		[ -f "$dir/config.json" ] || continue
		when=$(stat -c %Y "$dir/config.json" 2>/dev/null || printf '0')
		if [ "$when" -gt "$best_time" ]; then
			best="$dir/config.json"
			best_time=$when
		fi
	done
	[ -n "$best" ] && printf '%s\n' "$best"
}

# manual: local rules file; hma: fgp-hma expansion of HMA-OSS; contract:
# cq_uid_seccomp's lkm-rules. Without a marker, prefer a live HMA config, then
# the contract, then manual.
fgp_source_mode() {
	value=$(head -n 1 "$FGP_STORE/source" 2>/dev/null | tr -d '\r')
	case "$value" in
		manual|hma|contract) printf '%s\n' "$value" ;;
		*)
			if [ -n "$(fgp_find_hma_config)" ]; then
				printf 'hma\n'
			elif [ -f "$FGP_CONTRACT" ]; then
				printf 'contract\n'
			else
				printf 'manual\n'
			fi
			;;
	esac
}

# insmod with a hard timeout, output appended to the load log
fgp_insmod() {
	if command -v timeout >/dev/null 2>&1; then
		timeout 30 "$@" >>"$FGP_LOG" 2>&1 || true
	else
		"$@" >>"$FGP_LOG" 2>&1 || true
	fi
}

# kallsyms_lookup_name address from /proc/kallsyms, empty when hidden
fgp_kallsyms_addr() {
	old_restrict=$(cat /proc/sys/kernel/kptr_restrict 2>/dev/null)
	if [ -n "$old_restrict" ]; then
		echo 1 >/proc/sys/kernel/kptr_restrict 2>/dev/null
	fi
	addr=$(grep ' kallsyms_lookup_name$' /proc/kallsyms 2>/dev/null | head -n 1 | awk '{print "0x"$1}')
	if [ -n "$old_restrict" ]; then
		echo "$old_restrict" >/proc/sys/kernel/kptr_restrict 2>/dev/null
	fi
	printf '%s\n' "$addr"
}

fgp_load() {
	if [ -e "$FGP_STORE/disable_load" ]; then
		fgp_log "disabled by $FGP_STORE/disable_load"
		return 1
	fi
	if fgp_loaded; then
		return 0
	fi
	if [ ! -f "$FGP_KO" ]; then
		fgp_log "missing $FGP_KO"
		return 1
	fi

	# The module resolves kallsyms from kernel memory by itself, so try it
	# with no help first; the address is only fetched if that fails.
	how=resolver
	fgp_insmod insmod "$FGP_KO"

	addr=
	if ! fgp_loaded; then
		addr=$(fgp_kallsyms_addr)
		if [ -n "$addr" ]; then
			fgp_insmod insmod "$FGP_KO" kallsyms_lookup_name_fn="$addr"
			fgp_loaded && how="module_param"
		fi
	fi
	if ! fgp_loaded && command -v ksud >/dev/null 2>&1; then
		fgp_insmod ksud insmod "$FGP_KO"
		if [ -n "$addr" ]; then
			fgp_insmod ksud insmod "$FGP_KO" kallsyms_lookup_name_fn="$addr"
			fgp_loaded && how="module_param"
		fi
	fi

	if fgp_loaded; then
		fgp_log "loaded via ${how}"
		return 0
	fi
	fgp_log "load failed (see dmesg for fgetpriority)"
	return 1
}

# The kernel replaces the table atomically. On any parse/ioctl error the old
# table stays live, so this function can return non-zero without changing state.
fgp_push_file() {
	path=$1
	[ -f "$path" ] || return 1
	if command -v timeout >/dev/null 2>&1; then
		timeout 20 "$FGP_CTL" --load "$path" --device "$FGP_DEVICE" >>"$FGP_LOG" 2>&1
	else
		"$FGP_CTL" --load "$path" --device "$FGP_DEVICE" >>"$FGP_LOG" 2>&1
	fi
}

fgp_hma_sync() {
	[ -x "$FGP_HMA" ] || {
		fgp_log "missing $FGP_HMA"
		return 1
	}
	"$FGP_HMA" "$@" --out "$FGP_HMA_RULES" >>"$FGP_LOG" 2>&1
}

fgp_apply() {
	if [ -e "$FGP_STORE/disable_load" ]; then
		fgp_log "not applying: disabled"
		return 1
	fi
	if ! fgp_loaded; then
		fgp_log "not applying: module not loaded"
		return 1
	fi
	if [ ! -x "$FGP_CTL" ]; then
		fgp_log "missing $FGP_CTL"
		return 1
	fi
	if [ ! -e "$FGP_DEVICE" ]; then
		fgp_log "missing $FGP_DEVICE"
		return 1
	fi

	mode=$(fgp_source_mode)
	if [ "$mode" = hma ]; then
		if [ -f "$FGP_HMA_RULES" ]; then
			fgp_push_file "$FGP_HMA_RULES" || {
				fgp_log "push failed: $FGP_HMA_RULES (old rules kept)"
				return 1
			}
		else
			"$FGP_CTL" --clear --device "$FGP_DEVICE" >>"$FGP_LOG" 2>&1 || {
				fgp_log "clear failed"
				return 1
			}
		fi
	elif [ "$mode" = manual ]; then
		if [ -f "$FGP_STORE/rules" ]; then
			fgp_push_file "$FGP_STORE/rules" || {
				fgp_log "push failed: $FGP_STORE/rules (old rules kept)"
				return 1
			}
		else
			"$FGP_CTL" --clear --device "$FGP_DEVICE" >>"$FGP_LOG" 2>&1 || {
				fgp_log "clear failed"
				return 1
			}
		fi
	elif [ -f "$FGP_CONTRACT" ]; then
		fgp_push_file "$FGP_CONTRACT" || {
			fgp_log "push failed: $FGP_CONTRACT (old rules kept)"
			return 1
		}
		cp -f "$FGP_CONTRACT" "$FGP_STORE/.rules.new" 2>/dev/null &&
			chmod 600 "$FGP_STORE/.rules.new" 2>/dev/null &&
			mv -f "$FGP_STORE/.rules.new" "$FGP_STORE/rules" 2>/dev/null
	elif [ -f "$FGP_STORE/rules" ]; then
		fgp_push_file "$FGP_STORE/rules" || {
			fgp_log "push failed: $FGP_STORE/rules (old rules kept)"
			return 1
		}
	else
		"$FGP_CTL" --clear --device "$FGP_DEVICE" >>"$FGP_LOG" 2>&1 || {
			fgp_log "clear failed"
			return 1
		}
	fi

	"$FGP_CTL" --status --device "$FGP_DEVICE" >>"$FGP_LOG" 2>&1
	return 0
}