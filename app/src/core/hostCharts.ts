// The charts of one host's page.

import { promString } from './grafanaClient'

export interface HostQuery { expr: string; name: string }
export interface HostChart { title: string; unit: string; queries: HostQuery[] }

/** The inside of the braces that picks one host. */
export function hostSelector(hostLabel: string, host: string): string {
  return `${hostLabel}=${promString(host)}`
}

// Count physical links only. Bridges, taps and firewall links repeat the
// traffic of the NIC or VM behind them; bonds and VLANs (name.vlan) repeat
// their member links; tunnels repeat traffic sent over the NIC.
const VIRTUAL_DEVICES = [
  'lo', 'veth.*', 'docker.*', 'br-.*', 'vmbr.*', 'tap.*', 'fwbr.*', 'fwpr.*', 'fwln.*',
  'virbr.*', 'vnet.*', 'cali.*', 'flannel.*', 'cni.*', 'bond.*', 'vlan.*', '.+[.].+',
  'tailscale.*', 'wg.*', 'br[0-9]+', 'lxcbr.*', 'lxdbr.*', 'incusbr.*', 'ovs-.*',
  'kube-ipvs.*', 'cilium.*', 'zt.*', 'tun.*', 'ifb.*', 'dummy.*',
].join('|')

/**
 * `selector` is the inside of the braces, e.g. label="value". Rates use a
 * window of at least one step, so long ranges do not skip the samples between steps.
 */
export function hostCharts(selector: string, stepSeconds: number): HostChart[] {
  const window = `${Math.max(300, Math.ceil(stepSeconds))}s`
  const cpu = `100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle",${selector}}[${window}])))`
  const memory = `100 * (1 - (node_memory_MemAvailable_bytes{${selector}} / node_memory_MemTotal_bytes{${selector}}))`
  const diskSelector = `mountpoint="/",fstype!~"tmpfs|overlay",${selector}`
  const disk = `100 * (1 - (node_filesystem_avail_bytes{${diskSelector}} / node_filesystem_size_bytes{${diskSelector}}))`
  const devices = `device!~"${VIRTUAL_DEVICES}",${selector}`
  const receive = `sum(rate(node_network_receive_bytes_total{${devices}}[${window}]))`
  const transmit = `sum(rate(node_network_transmit_bytes_total{${devices}}[${window}]))`

  return [
    { title: 'CPU', unit: 'percent', queries: [{ expr: cpu, name: 'CPU' }] },
    { title: 'Memory', unit: 'percent', queries: [{ expr: memory, name: 'Memory' }] },
    { title: 'Root disk', unit: 'percent', queries: [{ expr: disk, name: 'Root disk' }] },
    { title: 'Network', unit: 'Bps', queries: [{ expr: receive, name: 'rx' }, { expr: transmit, name: 'tx' }] },
    {
      title: 'Load',
      unit: 'short',
      queries: ['load1', 'load5', 'load15'].map((name) => ({ expr: `node_${name}{${selector}}`, name })),
    },
  ]
}
