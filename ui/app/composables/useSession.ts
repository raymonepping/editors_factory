// The signed-in user, loaded once by the dashboard layout. `canOperate` only
// decides what the dashboard offers: the backend still enforces every role
// (backend/src/auth/authorize.js).
import type { UserSession } from '~/composables/useDemoApi'

export function useSession() {
  const session = useState<UserSession | null>('session', () => null)
  const canOperate = computed(
    () => session.value?.enabled === false || session.value?.role === 'factory-operator',
  )
  return { session, canOperate }
}
