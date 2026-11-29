import { html } from 'werft';
import { t } from './i18n.js';

export const renderUnknownBlock = () => html`<p class="ve-unknown-section">${t('section.unknown')}</p>`;
