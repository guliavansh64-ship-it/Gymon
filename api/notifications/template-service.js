import { VARIABLES } from './events.js';
import { validateTemplateContent } from './config-store.js';

export class NotificationTemplateService {
  constructor(configStore) { this.configStore = configStore; }

  get(event, channel) {
    const row = this.configStore.state.templates?.[event]?.[channel];
    if (!row || row.enabled === false) return null;
    return row.content;
  }

  validate(content, channel = 'sms') {
    return validateTemplateContent(content, channel === 'sms' ? 1200 : 4000);
  }

  render(event, channel, variables = {}) {
    const template = this.get(event, channel);
    if (!template) return null;
    return this.renderContent(template, channel, variables);
  }

  renderContent(content, channel, variables = {}) {
    const checked = this.validate(content, channel);
    if (!checked.ok) return null;
    return checked.content.replace(/{{\s*([^{}\s]+)\s*}}/g, (_all, name) => {
      if (!VARIABLES.includes(name)) return '';
      const value = variables[name];
      if (value === undefined || value === null) return '';
      return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, name === 'announcement_content' ? 4000 : 500);
    });
  }

  preview(event, channel, variables) { return this.render(event, channel, variables); }
}
