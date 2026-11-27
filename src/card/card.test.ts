import type { HassEntity } from 'home-assistant-js-websocket';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { ThermostatDial } from '../dial/dial';
import type { HomeAssistant } from '../ha-types';
import type { ThermostatCardConfig } from '../types';
import './card';
import type { ThermostatDarkCard } from './card';

const ENTITY_ID = 'climate.living_room';
const OTHER_ENTITY_ID = 'climate.bedroom';
const PENDING_MS = 3000;
const DIAMETER = 400;
/** Distance from the dial center to a point on the tick ring, in CSS pixels. */
const RING_RADIUS = 180;

type CallService = Mock<HomeAssistant['callService']>;
type FakeHass = HomeAssistant & { callService: CallService };

function climateEntity(
  attributes: Record<string, unknown>,
  { state = 'heat', entityId = ENTITY_ID } = {},
): HassEntity {
  return {
    entity_id: entityId,
    state,
    attributes: {
      current_temperature: 66,
      min_temp: 50,
      max_temp: 90,
      target_temp_step: 1,
      ...attributes,
    },
    last_changed: '',
    last_updated: '',
    context: { id: '', parent_id: null, user_id: null },
  };
}

function createHass(...entities: HassEntity[]): FakeHass {
  const states: Record<string, HassEntity> = {};
  for (const entity of entities) states[entity.entity_id] = entity;
  return {
    states,
    language: 'en',
    callService: vi.fn<HomeAssistant['callService']>().mockResolvedValue(undefined),
  };
}

/** Let promise callbacks (service calls settling) and Lit updates run. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function dialOf(card: ThermostatDarkCard): ThermostatDial {
  const dial = card.shadowRoot?.querySelector('thermostat-dial');
  if (!dial) throw new Error('The card has no dial');
  // happy-dom has no layout: give the dial the size it would have on screen.
  const svg = dial.shadowRoot?.querySelector('svg');
  if (svg) svg.getBoundingClientRect = () => new DOMRect(0, 0, DIAMETER, DIAMETER);
  return dial;
}

async function renderCard(
  entity: HassEntity,
  config: Partial<ThermostatCardConfig> = {},
  hass: FakeHass = createHass(entity),
) {
  const card = document.createElement('thermostat-dark-card');
  card.setConfig({ type: 'custom:thermostat-dark-card', entity: entity.entity_id, ...config });
  card.hass = hass;
  document.body.append(card);
  await flush();
  return { card, hass, dial: () => dialOf(card) };
}

/** Home Assistant pushes a new state for an entity. */
async function pushState(card: ThermostatDarkCard, entity: HassEntity): Promise<void> {
  card.hass = { ...card.hass, states: { ...card.hass.states, [entity.entity_id]: entity } };
  await flush();
}

async function tapDial(dial: ThermostatDial): Promise<void> {
  dial.shadowRoot?.querySelector('svg')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await flush();
}

async function tapChevron(dial: ThermostatDial, id: string): Promise<void> {
  const chevron = dial.shadowRoot?.querySelector(`.dial-chevron[data-id="${id}"]`);
  if (!chevron) throw new Error(`Chevron ${id} is not rendered`);
  chevron.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
  await flush();
}

/** Where on screen `temperature` sits on the tick ring (see `_pointerToTemperature`). */
function ringPoint(dial: ThermostatDial, temperature: number): PointerEventInit {
  const fraction = (temperature - dial.min_temp) / (dial.max_temp - dial.min_temp);
  const gapDegrees = 360 - dial.tick_degrees;
  const angle = ((gapDegrees / 2 + fraction * dial.tick_degrees) * Math.PI) / 180;
  const center = DIAMETER / 2;
  return {
    clientX: center - RING_RADIUS * Math.sin(angle),
    clientY: center + RING_RADIUS * Math.cos(angle),
  };
}

function pointer(dial: ThermostatDial, type: string, temperature: number): void {
  const svg = dial.shadowRoot?.querySelector('svg');
  svg?.dispatchEvent(
    new PointerEvent(type, { bubbles: true, pointerId: 1, ...ringPoint(dial, temperature) }),
  );
}

/** Drag on the ring from one temperature through the others, then lift (or lose) the pointer. */
async function drag(
  dial: ThermostatDial,
  [from, ...through]: number[],
  end: 'pointerup' | 'pointercancel' = 'pointerup',
): Promise<void> {
  pointer(dial, 'pointerdown', from);
  for (const temperature of through) {
    pointer(dial, 'pointermove', temperature);
    await flush();
  }
  pointer(dial, end, through[through.length - 1] ?? from);
  await flush();
}

function shownTarget(dial: ThermostatDial): string {
  const text = dial.shadowRoot?.querySelector('.dial-text--target')?.textContent ?? '';
  return text.replace(/\s+/g, '');
}

function setTemperatureCalls(hass: FakeHass): unknown[] {
  return hass.callService.mock.calls.map(([, , data]) => data);
}

function lastSetTemperatureCall(hass: FakeHass): unknown {
  const calls = setTemperatureCalls(hass);
  return calls[calls.length - 1];
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('thermostat-dark-card setpoint precision', () => {
  it('sends a step from the precise setpoint, not from the rounded display', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 68.9 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(hass.callService).toHaveBeenLastCalledWith('climate', 'set_temperature', {
      entity_id: ENTITY_ID,
      temperature: 69.9,
    });
  });
});

describe('thermostat-dark-card single setpoint adjustments', () => {
  const thermostat = () => climateEntity({ temperature: 70 });

  it('sends nothing when edit mode is entered and left without a change', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(hass.callService).not.toHaveBeenCalled();
  });

  it('sends a raised setpoint as soon as the arrow is tapped', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');

    expect(hass.callService).toHaveBeenCalledWith('climate', 'set_temperature', {
      entity_id: ENTITY_ID,
      temperature: 71,
    });
  });

  it('sends a lowered setpoint as soon as the arrow is tapped', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'target-down');

    expect(hass.callService).toHaveBeenCalledWith('climate', 'set_temperature', {
      entity_id: ENTITY_ID,
      temperature: 69,
    });
  });

  it('keeps an adjustment when the user navigates away right after it', async () => {
    const { card, dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    card.remove();
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(setTemperatureCalls(hass)).toEqual([{ entity_id: ENTITY_ID, temperature: 71 }]);
  });

  it('ends on the last value after rapid taps', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');

    expect(lastSetTemperatureCall(hass)).toEqual({ entity_id: ENTITY_ID, temperature: 73 });
  });

  it('sends taps made while a call is in flight as one later call, in order', async () => {
    const { dial, hass } = await renderCard(thermostat());
    const firstCall = deferred();
    hass.callService.mockReturnValueOnce(firstCall.promise);

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    firstCall.resolve();
    await flush();

    expect(setTemperatureCalls(hass)).toEqual([
      { entity_id: ENTITY_ID, temperature: 71 },
      { entity_id: ENTITY_ID, temperature: 73 },
    ]);
  });

  it('still sends queued taps after the user navigates away', async () => {
    const { card, dial, hass } = await renderCard(thermostat());
    const firstCall = deferred();
    hass.callService.mockReturnValueOnce(firstCall.promise);

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    card.remove();
    firstCall.resolve();
    await flush();

    expect(lastSetTemperatureCall(hass)).toEqual({ entity_id: ENTITY_ID, temperature: 72 });
  });

  it('does not send the change again when edit mode times out', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(hass.callService).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the card is removed without a change', async () => {
    const { card, dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    card.remove();
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(hass.callService).not.toHaveBeenCalled();
  });

  it('sends nothing when raising a setpoint already at the maximum', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 90 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');

    expect(hass.callService).not.toHaveBeenCalled();
  });

  it('sends nothing when lowering a setpoint already at the minimum', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 50 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-down');

    expect(hass.callService).not.toHaveBeenCalled();
  });

  it('stops sending once the maximum is reached', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 89 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');

    expect(setTemperatureCalls(hass)).toEqual([{ entity_id: ENTITY_ID, temperature: 90 }]);
  });
});

describe('thermostat-dark-card dual setpoint adjustments', () => {
  const thermostat = (idle = {}) =>
    climateEntity(
      { temperature: null, target_temp_low: 65, target_temp_high: 75, ...idle },
      { state: 'heat_cool' },
    );

  it('sends both setpoints when the low one is raised', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'low-up');

    expect(setTemperatureCalls(hass)).toEqual([
      { entity_id: ENTITY_ID, target_temp_low: 66, target_temp_high: 75 },
    ]);
  });

  it('sends both setpoints after adjusting the low and then the high one', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'low-up');
    await tapChevron(dial(), 'high-down');

    expect(lastSetTemperatureCall(hass)).toEqual({
      entity_id: ENTITY_ID,
      target_temp_low: 66,
      target_temp_high: 74,
    });
  });

  it('keeps the low setpoint out of the idle zone', async () => {
    const { dial, hass } = await renderCard(
      thermostat({ target_temp_low: 72, target_temp_high: 75 }),
      { idle_zone: 2 },
    );

    await tapDial(dial());
    await tapChevron(dial(), 'low-up');
    await tapChevron(dial(), 'low-up');

    expect(setTemperatureCalls(hass)).toEqual([
      { entity_id: ENTITY_ID, target_temp_low: 73, target_temp_high: 75 },
    ]);
  });

  it('keeps the high setpoint out of the idle zone', async () => {
    const { dial, hass } = await renderCard(
      thermostat({ target_temp_low: 70, target_temp_high: 73 }),
      { idle_zone: 2 },
    );

    await tapDial(dial());
    await tapChevron(dial(), 'high-down');
    await tapChevron(dial(), 'high-down');

    expect(setTemperatureCalls(hass)).toEqual([
      { entity_id: ENTITY_ID, target_temp_low: 70, target_temp_high: 72 },
    ]);
  });
});

describe('thermostat-dark-card read-only mode', () => {
  it('does not enter edit mode or send anything', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 70 }), {
      readonly: true,
    });

    await tapDial(dial());
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect({ editing: dial().editing, calls: hass.callService.mock.calls.length }).toEqual({
      editing: false,
      calls: 0,
    });
  });

  it('ignores the arrows when switched to read-only mid-edit', async () => {
    const { card, dial, hass } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    card.setConfig({ type: 'custom:thermostat-dark-card', entity: ENTITY_ID, readonly: true });
    await flush();
    await tapChevron(dial(), 'target-up');

    expect(hass.callService).not.toHaveBeenCalled();
  });
});

describe('thermostat-dark-card ring drag', () => {
  const thermostat = () => climateEntity({ temperature: 70 });

  it('sends one call with the final value when the drag ends', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await drag(dial(), [70, 72, 75, 78, 80]);

    expect(setTemperatureCalls(hass)).toEqual([{ entity_id: ENTITY_ID, temperature: 80 }]);
  });

  it('sends nothing while the pointer is still down', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    pointer(dial(), 'pointerdown', 70);
    pointer(dial(), 'pointermove', 75);
    pointer(dial(), 'pointermove', 80);
    await flush();

    expect({ shown: shownTarget(dial()), calls: hass.callService.mock.calls.length }).toEqual({
      shown: '80',
      calls: 0,
    });
  });

  it('keeps a finished drag when the user navigates away right after it', async () => {
    const { card, dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await drag(dial(), [70, 80]);
    card.remove();
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(setTemperatureCalls(hass)).toEqual([{ entity_id: ENTITY_ID, temperature: 80 }]);
  });

  it('sends nothing for a drag that ends where it started', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await drag(dial(), [70, 75, 70]);

    expect(hass.callService).not.toHaveBeenCalled();
  });

  it('puts the setpoint back and sends nothing when the gesture is cancelled', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await drag(dial(), [70, 80], 'pointercancel');

    expect({ shown: shownTarget(dial()), calls: hass.callService.mock.calls.length }).toEqual({
      shown: '70',
      calls: 0,
    });
  });

  it('ends on the right value when arrows and dragging are mixed', async () => {
    const { dial, hass } = await renderCard(thermostat());

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await drag(dial(), [71, 80]);
    await tapChevron(dial(), 'target-up');

    expect(setTemperatureCalls(hass)).toEqual([
      { entity_id: ENTITY_ID, temperature: 71 },
      { entity_id: ENTITY_ID, temperature: 80 },
      { entity_id: ENTITY_ID, temperature: 81 },
    ]);
  });
});

describe('thermostat-dark-card state from Home Assistant', () => {
  it('does not let a late state update undo newer taps', async () => {
    const { card, dial, hass } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    await pushState(card, climateEntity({ temperature: 71 }));
    await tapChevron(dial(), 'target-up');

    expect(lastSetTemperatureCall(hass)).toEqual({ entity_id: ENTITY_ID, temperature: 73 });
  });

  it('keeps showing the newest tap while older state arrives', async () => {
    const { card, dial } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    await pushState(card, climateEntity({ temperature: 71 }));

    expect(shownTarget(dial())).toBe('72');
  });

  it('shows the state Home Assistant reports once edit mode ends', async () => {
    const { card, dial } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await pushState(card, climateEntity({ temperature: 74 }));
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect(shownTarget(dial())).toBe('74');
  });

  it('shows a state change made elsewhere while edit mode is open but untouched', async () => {
    const { card, dial } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await pushState(card, climateEntity({ temperature: 74 }));

    expect(shownTarget(dial())).toBe('74');
  });

  it('goes back to the real setpoint when Home Assistant rejects the change', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 70 }));
    hass.callService.mockRejectedValueOnce(new Error('Rejected'));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');

    expect({ editing: dial().editing, shown: shownTarget(dial()) }).toEqual({
      editing: false,
      shown: '70',
    });
  });

  it('keeps sending queued taps after an earlier call is rejected', async () => {
    const { dial, hass } = await renderCard(climateEntity({ temperature: 70 }));
    const firstCall = deferred();
    hass.callService.mockReturnValueOnce(firstCall.promise);

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await tapChevron(dial(), 'target-up');
    firstCall.reject(new Error('Rejected'));
    await flush();

    expect(lastSetTemperatureCall(hass)).toEqual({ entity_id: ENTITY_ID, temperature: 72 });
  });

  it('ends the edit when the HVAC mode changes, so the next tap starts from the new setpoint', async () => {
    const { card, dial, hass } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    await pushState(card, climateEntity({ temperature: 76 }, { state: 'cool' }));
    await tapDial(dial());
    await tapChevron(dial(), 'target-up');

    expect(lastSetTemperatureCall(hass)).toEqual({ entity_id: ENTITY_ID, temperature: 77 });
  });

  it('sends the next tap to the new entity, from its setpoint, after the entity is changed', async () => {
    const living = climateEntity({ temperature: 70 });
    const bedroom = climateEntity({ temperature: 60 }, { entityId: OTHER_ENTITY_ID });
    const { card, dial, hass } = await renderCard(living, {}, createHass(living, bedroom));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    card.setConfig({ type: 'custom:thermostat-dark-card', entity: OTHER_ENTITY_ID });
    await flush();
    await tapDial(dial());
    await tapChevron(dial(), 'target-up');

    expect(lastSetTemperatureCall(hass)).toEqual({
      entity_id: OTHER_ENTITY_ID,
      temperature: 61,
    });
  });
});

describe('thermostat-dark-card lifecycle', () => {
  it('leaves no timer running once the card is removed', async () => {
    const { card, dial } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    card.remove();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('comes back out of edit mode, sending nothing more, when re-attached', async () => {
    const { card, dial, hass } = await renderCard(climateEntity({ temperature: 70 }));

    await tapDial(dial());
    await tapChevron(dial(), 'target-up');
    card.remove();
    document.body.append(card);
    await vi.advanceTimersByTimeAsync(PENDING_MS);

    expect({ editing: dial().editing, calls: hass.callService.mock.calls.length }).toEqual({
      editing: false,
      calls: 1,
    });
  });
});
