import { hermes } from './hermes'
import { proxmox } from './proxmox'
import { services } from './services'
import type { Extension } from './types'

export const extensions: readonly Extension[] = [proxmox, services, hermes]

export function extensionById(id: string): Extension | undefined {
  return extensions.find((e) => e.id === id)
}
