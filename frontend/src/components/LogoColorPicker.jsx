import React from 'react'
import { Icon } from './Icon'

export const logoColorPresets = [
  { name: 'Sky', border: '#3293d1', background: '#eff9ff' },
  { name: 'Mint', border: '#12a875', background: '#eafaf3' },
  { name: 'Coral', border: '#e76565', background: '#fff0ef' },
  { name: 'Amber', border: '#d98627', background: '#fff6e8' },
  { name: 'Violet', border: '#9561c9', background: '#f5effc' },
  { name: 'Teal', border: '#168c96', background: '#e9f8f8' },
]

export function LogoColorPicker({
  borderColor,
  backgroundColor,
  onBorderColorChange,
  onBackgroundColorChange,
  icon = 'spark',
  onIconChange,
}) {
  const selectedPreset = logoColorPresets.find(
    (preset) =>
      preset.border.toLowerCase() === borderColor.toLowerCase() &&
      preset.background.toLowerCase() === backgroundColor.toLowerCase(),
  )

  return (
    <div className="logo-color-picker">
      <div className="logo-color-picker-heading">
        <span
          className="logo-color-preview"
          style={{ borderColor, backgroundColor, color: borderColor }}
        >
          <Icon name={icon} size={20} />
        </span>
        <div>
          <strong>Logo colors</strong>
          <small>Choose a preset or customize each color.</small>
        </div>
      </div>
      {onIconChange && (
        <div className="workflow-logo-icon-options">
          <strong>Logo icon</strong>
          <div
            className="icon-options"
            role="group"
            aria-label="Workflow logo icon"
          >
            {[
              'spark',
              'layers',
              'grid',
              'clock',
              'bell',
              'arrow',
              'settings',
              'home',
            ].map((option) => (
              <button
                type="button"
                key={option}
                className={icon === option ? 'chosen' : ''}
                aria-pressed={icon === option}
                aria-label={`${option} icon`}
                onClick={() => onIconChange(option)}
              >
                <Icon name={option} size={17} />
              </button>
            ))}
          </div>
        </div>
      )}
      <div
        className="logo-color-presets"
        role="group"
        aria-label="Default logo color combinations"
      >
        {logoColorPresets.map((preset) => (
          <button
            type="button"
            key={preset.name}
            className={selectedPreset?.name === preset.name ? 'selected' : ''}
            aria-pressed={selectedPreset?.name === preset.name}
            onClick={() => {
              onBorderColorChange(preset.border)
              onBackgroundColorChange(preset.background)
            }}
          >
            <span
              className="logo-preset-swatch"
              style={{
                borderColor: preset.border,
                backgroundColor: preset.background,
                color: preset.border,
              }}
            >
              <Icon name={icon} size={15} />
            </span>
            <small>{preset.name}</small>
          </button>
        ))}
      </div>
      <div className="logo-custom-colors">
        <label>
          Border color
          <input
            type="color"
            value={borderColor}
            onChange={(event) => onBorderColorChange(event.target.value)}
          />
        </label>
        <label>
          Background color
          <input
            type="color"
            value={backgroundColor}
            onChange={(event) => onBackgroundColorChange(event.target.value)}
          />
        </label>
      </div>
    </div>
  )
}
