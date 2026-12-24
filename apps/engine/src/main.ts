import './offlineValidation'
import './styling/main.css'
import { ReplayClock } from '@ancadeba/game-runtime'
import { createPreviewProbe } from './previewProbe'
import '@ancadeba/ui-components/game.css'
import {
  createPlayerTiming,
  BrowserGameLanguagePreferences,
  BrowserGameSaveStore,
} from '@ancadeba/ui-components'
import { ContainerBuilder } from './ioc/containerBuilder'
import { loadRuntimeConfig } from './config'
import { DomEngineHost } from './engineHost'
import { EmbeddedGameResources, exportedStyles, offlineStorage } from './offlineGame'
import { HttpGameResources } from './gameResources'
import { selectLanguage } from '@ancadeba/schemas'
import { createTranslator } from '@ancadeba/utilities'
import en from '../languages/en/messages.json' with { type: 'json' }
import nl from '../languages/nl/messages.json' with { type: 'json' }

const app = document.querySelector<HTMLElement>('#app')

if (!app) {
  throw new Error('The application root is missing')
}

const applicationUrl = new URL(import.meta.env.BASE_URL, document.baseURI).href
const requestedLanguage = new URL(window.location.href).searchParams.get('language')
const preferredLanguages = requestedLanguage ? [requestedLanguage] : []
const uiLanguage = selectLanguage(['en', 'nl'], 'en', preferredLanguages)
const t = createTranslator(en, uiLanguage === 'nl' ? nl : en)

document.documentElement.lang = uiLanguage

let container: ReturnType<ContainerBuilder['build']> | undefined
let disposed = false
let releaseClock: (() => void) | undefined
let unsubscribeLanguage: (() => void) | undefined

import.meta.hot?.dispose(() => {
  disposed = true
  unsubscribeLanguage?.()
  releaseClock?.()
  container?.dispose()
})

try {
  const embedded = document.getElementById('ancadeba-game')
  const config = embedded ? { gameUrl: './game/' } : await loadRuntimeConfig(applicationUrl, fetch)

  if (!disposed) {
    const resources = embedded
      ? await EmbeddedGameResources.open(
          embedded.textContent ?? '',
          new URL(document.baseURI).pathname,
        )
      : new HttpGameResources(config.gameUrl, applicationUrl, fetch)

    embedded?.remove()

    const storage = embedded
      ? offlineStorage(
          () => window.localStorage,
          () => {
            const warning = document.createElement('p')
            warning.setAttribute('role', 'alert')
            warning.className = 'offline-storage-warning'
            warning.textContent = t('offline.storage')
            document.body.prepend(warning)
            document.body.classList.add('session-saves')
          },
        )
      : undefined

    const isolated = window.location.origin === 'https://ancadeba-preview.invalid'

    const manual =
      isolated && new URL(window.location.href).searchParams.get('clock') === 'manual'
        ? new ReplayClock()
        : undefined

    const timing = createPlayerTiming(window, document, manual)
    releaseClock = () => timing.dispose()
    const preview = isolated ? createPreviewProbe(timing.advance) : undefined

    container = new ContainerBuilder(
      config,
      applicationUrl,
      resources,
      new DomEngineHost(app, resources, exportedStyles(document)),
      {
        ...timing.runtime,
        traceRule: preview?.traceRule,
        saveStore: new BrowserGameSaveStore(
          () => storage ?? window.localStorage,
          resources.saveNamespace,
        ),
      },
      preferredLanguages,
      new BrowserGameLanguagePreferences(() => window.localStorage),
    ).build()

    const engine = container.resolve('engine')
    await engine.start()
    preview?.attach(engine)

    const localization = engine.game?.localization

    if (!disposed && requestedLanguage !== null && localization) {
      const syncLanguage = () => {
        const url = new URL(window.location.href)

        if (url.searchParams.get('language') === localization.current.language) return
        url.searchParams.set('language', localization.current.language)
        window.history.replaceState(window.history.state, '', url)
      }

      syncLanguage()
      unsubscribeLanguage = localization.subscribe(syncLanguage)
    }
  }
} catch (error) {
  releaseClock?.()
  container?.dispose()

  if (!disposed) {
    app.textContent = t(
      document.getElementById('ancadeba-game') || location.protocol === 'file:'
        ? 'offline.error'
        : 'startup.error',
    )
    throw error
  }
}
