### fgetpriority

A small LKM to filter sys_getpriority / sys_setpriority / sys_ioprio_get / sys_ioprio_set

Usage (LKM):

```shell
insmod fgetpriority.ko

```

The module finds its symbols by rebuilding the kallsyms tables in memory
(`resolver/`, from dere3046's kallrecon), so it does not need an exported
`kallsyms_lookup_name` and does not read `/proc/kallsyms`.

Usage (LKM, if above fails):
```shell
#!/bin/sh

kptr_set=$(cat /proc/sys/kernel/kptr_restrict)
echo 1 > /proc/sys/kernel/kptr_restrict
addr=$(grep " kallsyms_lookup_name$" /proc/kallsyms | awk {'print "0x"$1'})
echo $kptr_set > /proc/sys/kernel/kptr_restrict

insmod fgetpriority.ko kallsyms_lookup_name_fn="$addr"

```

Usage (built-in):
- just compile it in :^)

The `kallsyms_lookup_name_fn` parameter above is only a fallback for kernels
where the in-memory scan gives up; it is no longer required.

Compatibility:
- CONFIG_ARM64=y
- CONFIG_KALLSYMS=y
- CONFIG_KALLSYMS_ALL=y (fallback path only)

