## ADDED Requirements

### Requirement: Preserve local configuration
Profile preparation SHALL update only the managed Desktop fragment and preserve surrounding user settings.

#### Scenario: Repeated preparation
- **WHEN** a user prepares an unchanged Desktop profile twice
- **THEN** the second run leaves its patch byte-identical

### Requirement: Explicit activation
The workspace SHALL keep mobile access and automatic SSH reconnection inactive by default.

#### Scenario: Local startup
- **WHEN** the local profile starts without mobile opt-in
- **THEN** the relay stays inactive and no saved SSH session reconnects

### Requirement: Independent project settings
Workspace services SHALL scope project presets to the selected root.

#### Scenario: Select a preset
- **WHEN** a user selects general in one workspace
- **THEN** a separate workspace retains its development preset
