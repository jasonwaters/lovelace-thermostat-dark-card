import {
  type CSSResultGroup,
  css,
  html,
  LitElement,
  type PropertyValues,
  type TemplateResult,
} from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { DEFAULT_CONFIG } from '../const';
import type { ThermostatDial } from '../dial/dial';
import type { TemperatureChange } from '../dial/dial-interaction';
import type { HomeAssistant } from '../ha-types';
import { hasEntityChanged } from '../ha-types';
import { localize } from '../localize/index';
import { AUTO_SKIN, getAvailableSkins, isSkinName } from '../skins/index';
import type { HvacAction, ThermostatCardConfig } from '../types';
import '../dial/dial';

type SetTemperatureData = TemperatureChange & { entity_id: string };

@customElement('thermostat-dark-card')
export class ThermostatDarkCard extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;
  @state() private _config!: ThermostatCardConfig;
  @query('thermostat-dial') private _dial?: ThermostatDial;
  /** The newest change waiting to be sent while an earlier call is in flight. */
  private _queuedChange: SetTemperatureData | null = null;
  private _sending = false;

  public static getConfigForm() {
    return {
      schema: [
        { name: 'entity', required: true, selector: { entity: { domain: 'climate' } } },
        { name: 'name', selector: { text: {} } },
        {
          type: 'grid',
          name: '',
          flatten: true,
          schema: [
            {
              name: 'skin',
              selector: { select: { options: getAvailableSkins(), mode: 'dropdown' } },
            },
            { name: 'step', selector: { number: { min: 0.5, max: 5, step: 0.5, mode: 'box' } } },
            { name: 'pending', selector: { number: { min: 1, max: 30, step: 1, mode: 'box' } } },
          ],
        },
        { name: 'ambient_temperature', selector: { entity: { domain: 'sensor' } } },
        { name: 'status_entity', selector: { entity: { domain: ['sensor', 'input_text'] } } },
        {
          type: 'grid',
          name: '',
          flatten: true,
          schema: [
            { name: 'hide_name', selector: { boolean: {} } },
            { name: 'readonly', selector: { boolean: {} } },
            { name: 'show_power_toggle', selector: { boolean: {} } },
            { name: 'show_preset_indicator', selector: { boolean: {} } },
          ],
        },
      ],
      computeLabel: (schema: { name: string }) => {
        const lang = document.documentElement.lang || 'en';
        return localize(`editor_${schema.name}`, lang) ?? schema.name;
      },
    };
  }

  public static getStubConfig(hass?: { states: Record<string, unknown> }): Record<string, unknown> {
    const entities = hass ? Object.keys(hass.states).filter((e) => e.startsWith('climate.')) : [];
    return { entity: entities[0] || 'climate.thermostat' };
  }

  public setConfig(config: ThermostatCardConfig): void {
    if (!config?.entity) {
      throw new Error('Entity is required');
    }
    this._config = {
      ...DEFAULT_CONFIG,
      ...config,
      // An unknown skin name is a typo, not a theme — fall back to `auto`.
      skin: config.skin && isSkinName(config.skin) ? config.skin : AUTO_SKIN,
    };
  }

  public getCardSize(): number {
    return 6;
  }

  public getGridOptions() {
    return {
      columns: 6,
      min_columns: 3,
    };
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (!this._config) return false;
    // A theme change repaints the dial even when the entity state is the same.
    const oldHass = changedProps.get('hass') as HomeAssistant | undefined;
    if (oldHass && oldHass.themes?.darkMode !== this.hass.themes?.darkMode) return true;
    if (oldHass && oldHass.themes?.theme !== this.hass.themes?.theme) return true;
    return hasEntityChanged(this, changedProps, this._config.entity);
  }

  protected render(): TemplateResult {
    if (!this.hass || !this._config) return html``;

    const entity = this.hass.states[this._config.entity];
    if (!entity) {
      return html`
        <ha-card>
          <div class="warning">Entity not found: ${this._config.entity}</div>
        </ha-card>
      `;
    }

    const attrs = entity.attributes;

    // Resolve ambient temperature (external sensor or entity attribute)
    let currentTemp = attrs.current_temperature as number;
    if (this._config.ambient_temperature) {
      const ambientEntity = this.hass.states[this._config.ambient_temperature];
      if (ambientEntity) {
        currentTemp = parseFloat(ambientEntity.state);
      }
    }

    const hvacAction = (attrs.hvac_action || entity.state) as HvacAction;
    const hvacMode = entity.state as string;
    const presetMode = (attrs.preset_mode as string) || null;

    const temperature = (attrs.temperature as number) ?? null;
    const targetTempLow = (attrs.target_temp_low as number) ?? null;
    const targetTempHigh = (attrs.target_temp_high as number) ?? null;

    const minTemp = this._config.range_min ?? (attrs.min_temp as number) ?? 7;
    const maxTemp = this._config.range_max ?? (attrs.max_temp as number) ?? 35;
    const step = this._config.step ?? (attrs.target_temp_step as number) ?? 0.5;

    const name =
      this._config.hide_name || this._config.name === false
        ? ''
        : (this._config.name ?? (attrs.friendly_name as string) ?? '');

    return html`
      <ha-card>
        ${name ? html`<div class="card-title">${name}</div>` : ''}
        ${keyed(
          // A fresh dial per entity, so an edit never carries over to another thermostat.
          this._config.entity,
          html`<thermostat-dial
          .current_temperature=${currentTemp}
          .temperature=${temperature}
          .target_temp_low=${targetTempLow}
          .target_temp_high=${targetTempHigh}
          .min_temp=${minTemp}
          .max_temp=${maxTemp}
          .target_temp_step=${step}
          .hvac_action=${hvacAction}
          .hvac_mode=${hvacMode}
          .preset_mode=${presetMode}
          .diameter=${this._config.diameter}
          .num_ticks=${this._config.num_ticks}
          .tick_degrees=${this._config.tick_degrees}
          .pending=${this._config.pending}
          .idle_zone=${this._config.idle_zone}
          .show_ticks=${this._config.show_ticks ?? true}
          .show_power_toggle=${this._config.show_power_toggle ?? true}
          .show_preset_indicator=${this._config.show_preset_indicator ?? true}
          .readonly=${this._config.readonly ?? false}
          .skin=${this._config.skin}
          .dark_mode=${this.hass.themes?.darkMode}
          .colors=${this._config.colors}
          ._presetIcons=${this._config.preset_icons}
          .status_text=${this._resolveStatusText()}
          @temperature-changed=${this._handleTemperatureChanged}
          @toggle=${this._handleToggle}
          @more-info=${this._handleMoreInfo}
        ></thermostat-dial>`,
        )}
      </ha-card>
    `;
  }

  private _handleTemperatureChanged(e: CustomEvent<TemperatureChange>): void {
    this._queuedChange = { entity_id: this._config.entity, ...e.detail };
    if (!this._sending) void this._sendQueuedChanges();
  }

  /**
   * Send setpoint changes to Home Assistant one call at a time.
   *
   * Waiting for each call keeps them in the order the user made them, and
   * taps made while a call is in flight collapse into a single newest call.
   * This runs on promises rather than DOM events, so it finishes even after
   * the card has been taken off the page.
   */
  private async _sendQueuedChanges(): Promise<void> {
    this._sending = true;
    while (this._queuedChange) {
      const change = this._queuedChange;
      this._queuedChange = null;
      try {
        await this.hass.callService('climate', 'set_temperature', change);
      } catch {
        // Home Assistant has already told the user why the call failed. Stop
        // showing the rejected value, unless a newer change is on its way.
        if (!this._queuedChange) this._dial?.cancelEditing();
      }
    }
    this._sending = false;
  }

  private _handleToggle(): void {
    const entity = this.hass.states[this._config.entity];
    const service = entity.state === 'off' ? 'turn_on' : 'turn_off';
    this.hass.callService('climate', service, {
      entity_id: this._config.entity,
    });
  }

  private _handleMoreInfo(): void {
    const event = new CustomEvent('hass-more-info', {
      bubbles: true,
      composed: true,
      detail: { entityId: this._config.entity },
    });
    this.dispatchEvent(event);
  }

  private _resolveStatusText(): string | null {
    if (!this._config.status_entity) return null;
    const entity = this.hass.states[this._config.status_entity];
    if (!entity) return null;
    const state = entity.state;
    if (!state || state === 'unknown' || state === 'unavailable') return null;
    return state;
  }

  static get styles(): CSSResultGroup {
    return css`
      ha-card {
        padding: 16px;
        overflow: hidden;
      }
      .card-title {
        font-size: 1.2em;
        color: var(--secondary-text-color);
        text-align: center;
        padding-bottom: 8px;
        font-weight: 400;
      }
      .warning {
        padding: 16px;
        color: var(--error-color);
      }
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'thermostat-dark-card': ThermostatDarkCard;
  }
}
