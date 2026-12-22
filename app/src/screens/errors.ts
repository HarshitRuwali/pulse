import { GrafanaError } from '../core/errors'
import { kit } from '../state/device'

/** What went wrong and, when the phone can tell, what to do about it. */
export function explain(error: Error): string {
  if (error instanceof GrafanaError && error.kind === 'transport') {
    return kit.hasTailnetAddress()
      ? 'Tailscale is connected, but Grafana does not answer.'
      : 'Can’t reach Grafana. If it is on your tailnet, connect Tailscale.'
  }
  return error.message
}
