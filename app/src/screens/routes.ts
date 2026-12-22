import { useNavigation, type StackNavigationProp } from 'nitro-ui-navigation'
import type { AlertInstance, DashboardRef } from '../core/types'
import type { ExtensionSession, Resource, ResourceAction } from '../extensions/types'

export type Routes = {
  Home: undefined
  Host: { name: string }
  Alert: { alert: AlertInstance }
  Board: { board: DashboardRef }
  Logs: { query: string; title: string }
  Settings: undefined
  Extension: { id: string }
  Link: { extensionId: string; host: string }
  Action: { extensionId: string; session: ExtensionSession; resource: Resource; action: ResourceAction }
}
export const useNav = () => useNavigation<StackNavigationProp<Routes>>()
