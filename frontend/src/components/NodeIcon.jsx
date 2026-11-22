import { Icon } from './Icon'
import discordIcon from '../assets/node-icons/discord.svg'
import aiIcon from '../assets/node-icons/ai.svg'
import conditionIcon from '../assets/node-icons/condition.svg'
import emailIcon from '../assets/node-icons/email.svg'
import filterIcon from '../assets/node-icons/filter.svg'
import googleSheetsIcon from '../assets/node-icons/google-sheets.svg'
import githubIcon from '../assets/node-icons/github.svg'
import hubspotIcon from '../assets/node-icons/hubspot.svg'
import microsoft365Icon from '../assets/node-icons/microsoft-365.svg'
import manualTriggerIcon from '../assets/node-icons/manual-trigger.svg'
import notificationIcon from '../assets/node-icons/notification.svg'
import scheduleIcon from '../assets/node-icons/schedule.svg'
import textIcon from '../assets/node-icons/text.svg'
import trelloIcon from '../assets/node-icons/trello.svg'
import zohoIcon from '../assets/node-icons/zoho.svg'
import webhookIcon from '../assets/node-icons/webhook.svg'

const brandAssets = {
  ai: aiIcon,
  condition: conditionIcon,
  discord: discordIcon,
  email: emailIcon,
  filter: filterIcon,
  google_sheets: googleSheetsIcon,
  github: githubIcon,
  hubspot: hubspotIcon,
  microsoft_365: microsoft365Icon,
  manual_trigger: manualTriggerIcon,
  ntfy: notificationIcon,
  schedule: scheduleIcon,
  text: textIcon,
  trello: trelloIcon,
  webhook: webhookIcon,
  zoho: zohoIcon,
}

const brandMarks = {
  http: ['#0f766e', 'API'],
}

const fallbackIcons = {
  triggers: 'clock',
  control: 'settings',
  ai: 'spark',
  data: 'grid',
}

export function NodeIcon({ icon, category, size = 18, className = '' }) {
  const asset = brandAssets[icon]
  if (asset) {
    return (
      <img
        className={`node-brand-image ${className}`.trim()}
        src={asset}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
      />
    )
  }

  const mark = brandMarks[icon]
  if (mark) {
    return (
      <span
        className={`node-brand-icon ${className}`.trim()}
        style={{ '--node-brand-color': mark[0], width: size, height: size }}
        aria-hidden="true"
      >
        <span>{mark[1]}</span>
      </span>
    )
  }

  return (
    <Icon
      name={fallbackIcons[category] || 'spark'}
      size={size}
      className={className}
    />
  )
}
