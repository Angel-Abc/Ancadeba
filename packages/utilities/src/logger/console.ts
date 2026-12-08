import { formatMessageForConsole } from '../formatters/formatMessage.js'
import { LogLevel, type IConsole, type ILogger } from './index.js'

function logMessage(
  console: IConsole,
  colors: boolean,
  logLevel: LogLevel,
  category: string,
  message: string,
  ...args: unknown[]
): string {
  const { formattedMessage, extraArgs } = formatMessageForConsole(message, ...args)
  const formattedCategory = extraArgs.length > 0 ? category.replaceAll('%', '%%') : category
  const finalMessage = category ? `[${formattedCategory}] ${formattedMessage}` : formattedMessage

  switch (logLevel) {
    case LogLevel.debug:
      console.debug(colors ? '\x1B[37m' + finalMessage + '\x1B[0m' : finalMessage, ...extraArgs)
      break
    case LogLevel.info:
      console.info(finalMessage, ...extraArgs)
      break
    case LogLevel.warning:
      console.warn(
        colors ? '\x1B[1m\x1B[33m' + finalMessage + '\x1B[0m' : finalMessage,
        ...extraArgs,
      )
      break
    case LogLevel.error:
      console.error(
        colors ? '\x1B[1m\x1B[31m' + finalMessage + '\x1B[0m' : finalMessage,
        ...extraArgs,
      )
      break
    default:
      console.log(finalMessage, ...extraArgs)
      break
  }

  return extraArgs.length ? finalMessage.replaceAll('%%', '%') : finalMessage
}

export class ConsoleLogger implements ILogger {
  constructor(
    private readonly console: IConsole,
    private readonly colors = false,
  ) {}
  debug(category: string, message: string, ...args: unknown[]): string {
    return logMessage(this.console, this.colors, LogLevel.debug, category, message, ...args)
  }
  info(category: string, message: string, ...args: unknown[]): string {
    return logMessage(this.console, this.colors, LogLevel.info, category, message, ...args)
  }
  warn(category: string, message: string, ...args: unknown[]): string {
    return logMessage(this.console, this.colors, LogLevel.warning, category, message, ...args)
  }
  error(category: string, message: string, ...args: unknown[]): string {
    return logMessage(this.console, this.colors, LogLevel.error, category, message, ...args)
  }
}
