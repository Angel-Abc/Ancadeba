import './styling/main.css'
import '@ancadeba/ui-components/game.css'
import {
  createBrowserTiming,
  BrowserGameLanguagePreferences,
  BrowserGameSaveStore,
} from '@ancadeba/ui-components'
import { ContainerBuilder } from './ioc/containerBuilder'
import { loadRuntimeConfig } from './config'
import { DomEngineHost } from './engineHost'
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
let unsubscribeLanguage: (() => void) | undefined

import.meta.hot?.dispose(() => {
  disposed = true
  unsubscribeLanguage?.()
  container?.dispose()
})

try {
  const config = await loadRuntimeConfig(applicationUrl, fetch)

  if (!disposed) {
    const resources = new HttpGameResources(config.gameUrl, applicationUrl, fetch)
    container = new ContainerBuilder(
      config,
      applicationUrl,
      fetch,
      new DomEngineHost(app, resources),
      {
        ...createBrowserTiming(window),
        saveStore: new BrowserGameSaveStore(() => window.localStorage, resources.saveNamespace),
      },
      preferredLanguages,
      new BrowserGameLanguagePreferences(() => window.localStorage),
    ).build()

    const engine = container.resolve('engine')
    await engine.start()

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
  container?.dispose()

  if (!disposed) {
    app.textContent = t('startup.error')
    throw error
  }
}
