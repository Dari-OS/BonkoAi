import { useTranslation } from 'react-i18next';
import { useBonkoStore } from '@/stores/bonkoStore';

const TOOL_KEYS = {
  web_search: 'advisor.activity.tools.web_search',
  browser: 'advisor.activity.tools.browser',
  run_js: 'advisor.activity.tools.run_js',
  read_file: 'advisor.activity.tools.read_file',
  update_company_profile: 'advisor.activity.tools.update_company_profile',
} as const;

function isKnownTool(name: string): name is keyof typeof TOOL_KEYS {
  return Object.prototype.hasOwnProperty.call(TOOL_KEYS, name);
}

/** Plain-language, localized description of what the agent is doing right now. */
export function useActivityLabel(): string {
  const { t } = useTranslation('workspace');
  const toolName = useBonkoStore((s) => s.activeToolName);
  const hasTurns = useBonkoStore((s) => s.turns.length > 0);
  const streaming = useBonkoStore((s) => s.streamingText.length > 0);

  if (toolName) {
    return isKnownTool(toolName)
      ? t(TOOL_KEYS[toolName])
      : t('advisor.activity.tools.fallback');
  }
  if (!hasTurns && !streaming) return t('advisor.activity.starting');
  return t('advisor.activity.thinking');
}
