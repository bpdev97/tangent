# Tangent server recovery

## Update refused: old service launcher

Tangent blocks remote updates if the running launcher predates 0.2.32 or its version
cannot be verified. Older launchers can damage the database during rollback.

If the error gives a `t3 service restart` command, the service already points to a safe
launcher. Run that command on the server with its exact `--base-dir`, wait for the
connection to return, then retry the update. Skip the manual procedure.

### Manual update

Use a separate terminal on the host and the Tangent CLI. Confirm the service home
with `t3 service status` and the installed service definition. The default is
`~/.bpdev-code`. Substitute the actual home for `<home>` in each command.

1. Disconnect every desktop SSH environment for this home until recovery is complete.
   Leave regular SSH sessions open.
2. Stop the service and keep its definition. For a foreground launcher, press Ctrl-C.
   On Linux, run `systemctl --user stop tangent.service` and check
   `systemctl --user status tangent.service`. On macOS, run
   `launchctl bootout gui/$(id -u)/com.bpdev97.tangent.service` and check that
   `launchctl print gui/$(id -u)/com.bpdev97.tangent.service` reports no service.
3. Wait for both launcher and server processes to exit. **There is no automatic backup.**
   Copy `<home>/userdata/statev2.sqlite` (or `state.sqlite` for a legacy database)
   and any adjacent `-wal` and `-shm` files to a new private directory. Verify the copies.
4. Run `t3 update --yes --base-dir "<home>"` and check `t3 service status --base-dir "<home>"`.
   If stopped, disabled or missing, run `t3 service install --base-dir "<home>"`.
   Reconnect only once the service is running again.
