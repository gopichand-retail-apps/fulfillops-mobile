import { DarkTheme, DefaultTheme, type LinkingOptions, NavigationContainer } from "@react-navigation/native"
import { createNativeStackNavigator } from "@react-navigation/native-stack"
import { focusManager, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { Component, type ReactNode, useEffect, useRef, useState } from "react"
import { Alert, AppState, Linking, useColorScheme } from "react-native"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { z } from "zod"
import { uuid } from "../shared/contracts"
import { ApiError, accessDenied, readSites, request } from "./data/client"
import { clearReadCache, forgetLogin, type Login, prepareSignOut, storedLogin } from "./data/device"
import Auth from "./features/Auth"
import WorkDetail from "./features/Detail"
import Queue from "./features/Queue"
import Recovery from "./features/Recovery"
import Release from "./features/Release"
import { type RouteMap, type Screen, siteQueryScope, siteRoleKey } from "./features/types"
import { text } from "./shared/content"
import { Button, Card, Copy, ErrorNotice, Loading, Page } from "./shared/ui"

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 3000 }, mutations: { retry: false } },
})
const Stack = createNativeStackNavigator<RouteMap>()
const schemes = ["orderflow-dev://", "orderflow-it://"]
function allowedLink(url: string | null | undefined) {
  if (!url) return null
  const matched = /^orderflow-(?:dev|it):\/\/sites\/([^/]+)\/work\/([^/]+)$/.exec(url)
  return matched && uuid.safeParse(matched[1]).success && uuid.safeParse(matched[2]).success ? url : null
}
const linking: LinkingOptions<RouteMap> = {
  prefixes: schemes,
  config: { screens: { Detail: "sites/:siteId/work/:workId" } },
  async getInitialURL() {
    return allowedLink(await Linking.getInitialURL())
  },
  subscribe(listener) {
    const sub = Linking.addEventListener("url", (event) => {
      const url = allowedLink(event.url)
      if (url) listener(url)
    })
    return () => sub.remove()
  },
}
class ScreenBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <Page>
        <Copy>{text("unavailable")}</Copy>
        <Button label={text("retry")} press={() => this.setState({ failed: false })} />
      </Page>
    ) : (
      this.props.children
    )
  }
}

function Workspace({
  login,
  onExit,
  onReauthenticate,
}: {
  login: Login
  onExit: () => void
  onReauthenticate: (value: Login) => void
}) {
  const [signOutError, setSignOutError] = useState<unknown>()
  const [leaving, setLeaving] = useState(false)
  const ending = useRef(false)
  const [sessionDenied, setSessionDenied] = useState(false)
  const [denied, setDenied] = useState<Record<string, ApiError>>({})
  const [checkingSite, setCheckingSite] = useState<string>()
  const theme = useColorScheme() === "dark" ? DarkTheme : DefaultTheme
  const grants = useQuery({
    queryKey: ["grants", login.token],
    queryFn: () => readSites(login.token),
    refetchOnWindowFocus: "always",
  })
  const sites = grants.data?.sites ?? []
  const grantError = accessDenied(grants.error) ? grants.error : undefined
  const invalid = sessionDenied || grantError?.status === 401
  function onDenied(siteId: string, error: unknown) {
    if (!accessDenied(error)) return
    if (error.status === 401) setSessionDenied(true)
    else setDenied((previous) => (previous[siteId] ? previous : { ...previous, [siteId]: error }))
  }
  const staff = { login, sites, onDenied }
  const refreshGrants = grants.refetch
  useEffect(() => {
    if (Object.keys(denied).length && !invalid) void refreshGrants()
  }, [denied, invalid, refreshGrants])
  useEffect(() => {
    const roles = new Map(grants.data?.sites.map((site) => [site.id, siteRoleKey(site)]))
    client.removeQueries({
      queryKey: ["site", login.token],
      predicate: ({ queryKey }) => {
        const id = String(queryKey[2])
        return invalid || !!grantError || !!denied[id] || (!!grants.data && roles.get(id) !== queryKey[3])
      },
    })
  }, [denied, grantError, grants.data, invalid, login.token])

  async function exit(discardDrafts = false) {
    if (ending.current) return
    ending.current = true
    setSignOutError(undefined)
    try {
      const outcome = await prepareSignOut(login, discardDrafts)
      if (outcome === "draft") {
        Alert.alert(text("signOut"), text("discardDrafts"), [
          { text: text("dismiss"), style: "cancel" },
          {
            text: text("discard"),
            style: "destructive",
            onPress: () => {
              void exit(true)
            },
          },
        ])
        return
      }
      setLeaving(true)
      await forgetLogin()
      // Local sign-out must remain available even when the service cannot revoke the token immediately.
      void request("/v1/sessions/current", z.undefined(), { method: "DELETE", token: login.token }).catch(
        () => undefined,
      )
      client.clear()
      onExit()
    } catch (error) {
      setSignOutError(error)
    } finally {
      ending.current = false
      setLeaving(false)
    }
  }
  if (leaving || grants.isPending)
    return (
      <Page>
        <Loading />
      </Page>
    )
  if (invalid)
    return (
      <Auth
        fixedLogin={login.login}
        onLogin={onReauthenticate}
        onSignOut={() => void exit()}
        signOutError={signOutError}
      />
    )
  if (grants.isError && (!grants.data || grantError))
    return (
      <Page>
        <ErrorNotice error={grants.error} />
        <Button
          label={text("retry")}
          press={() => {
            void grants.refetch()
          }}
        />
        <Button
          secondary
          label={text("signOut")}
          press={() => {
            void exit()
          }}
        />
        <ErrorNotice error={signOutError} />
      </Page>
    )

  function siteScreen({ navigation }: Screen<"Sites">) {
    return (
      <Page>
        <Copy kind="eyebrow">{text("training")}</Copy>
        <Copy kind="title">{text("enterSite")}</Copy>
        {sites.length === 0 && <Copy>{text("noSites")}</Copy>}
        {sites.map((site) => (
          <Card key={site.id}>
            <Copy kind="h2">{site.name}</Copy>
            <Copy kind="meta">{site.timeZone}</Copy>
            <Button label={text("queue")} press={() => navigation.navigate("Queue", { siteId: site.id })} />
          </Card>
        ))}
        <ErrorNotice error={signOutError} />
        <Button
          secondary
          label={text("signOut")}
          press={() => {
            void exit()
          }}
        />
      </Page>
    )
  }

  function siteScreenContent(siteId: string, routeKey: string, content: ReactNode) {
    const site = sites.find((entry) => entry.id === siteId)
    const error = denied[siteId]
    if (!site || error) {
      return (
        <Page>
          <ErrorNotice error={error ?? new ApiError("SCOPE_UNAVAILABLE")} />
          <Button
            label={text("retry")}
            disabled={checkingSite !== undefined}
            press={async () => {
              setCheckingSite(siteId)
              try {
                const refreshed = await refreshGrants()
                if (!refreshed.isSuccess || !refreshed.data.sites.some((entry) => entry.id === siteId)) return
                client.removeQueries({ queryKey: siteQueryScope(login.token, siteId) })
                setDenied((previous) => {
                  const next = { ...previous }
                  delete next[siteId]
                  return next
                })
              } finally {
                setCheckingSite(undefined)
              }
            }}
          />
        </Page>
      )
    }
    return <ScreenBoundary key={`${routeKey}:${siteRoleKey(site)}`}>{content}</ScreenBoundary>
  }

  return (
    <NavigationContainer theme={theme} linking={linking}>
      <Stack.Navigator initialRouteName="Sites">
        <Stack.Screen name="Sites" options={{ title: text("app") }}>
          {siteScreen}
        </Stack.Screen>
        <Stack.Screen name="Queue" options={{ title: text("queue") }}>
          {(props) =>
            siteScreenContent(props.route.params.siteId, props.route.key, <Queue {...props} staff={staff} />)
          }
        </Stack.Screen>
        <Stack.Screen name="Detail" options={{ title: text("detail") }}>
          {(props) =>
            siteScreenContent(props.route.params.siteId, props.route.key, <WorkDetail {...props} staff={staff} />)
          }
        </Stack.Screen>
        <Stack.Screen name="Release" options={{ title: text("create") }}>
          {(props) =>
            siteScreenContent(props.route.params.siteId, props.route.key, <Release {...props} staff={staff} />)
          }
        </Stack.Screen>
        <Stack.Screen name="Recovery" options={{ title: text("recovery") }}>
          {(props) =>
            siteScreenContent(props.route.params.siteId, props.route.key, <Recovery {...props} staff={staff} />)
          }
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
  )
}

export default function App() {
  const [login, setLogin] = useState<Login>()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let active = true
    void clearReadCache().catch(() => undefined)
    storedLogin()
      .then((value) => {
        if (active) setLogin(value)
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setReady(true)
      })
    const state = AppState.addEventListener("change", (value) => focusManager.setFocused(value === "active"))
    return () => {
      active = false
      state.remove()
    }
  }, [])
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={client}>
        <ScreenBoundary>
          {!ready ? (
            <Page>
              <Loading />
            </Page>
          ) : login ? (
            <Workspace
              key={login.token}
              login={login}
              onExit={() => setLogin(undefined)}
              onReauthenticate={(value) => {
                client.clear()
                setLogin(value)
              }}
            />
          ) : (
            <Auth onLogin={setLogin} />
          )}
        </ScreenBoundary>
      </QueryClientProvider>
    </SafeAreaProvider>
  )
}
