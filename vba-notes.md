---
layout: section
title: "VBA Notes"
section: VBA
classes: wide
excerpt: "Excel & Outlook automation snippets, setup patterns, and working macros."
permalink: /vba-notes
---

## Quick Setup Checklist

| Setting | Why it matters |
| :--- | :--- |
| **`Option Explicit`** | Forces you to declare every variable—catches typos before they break a loop. |
| **Screen Updating Off** | `Application.ScreenUpdating = False` stops Excel from flickering during heavy loops. |
| **Manual Calculation** | `Application.Calculation = xlCalculationManual` prevents formulas from recalculating on every cell write. |

### Drop-in Speed Boilerplate

```vba
Option Explicit

Sub FastMacroTemplate()
    Application.ScreenUpdating = False
    Application.Calculation = xlCalculationManual
    Application.EnableEvents = False

    On Error GoTo CleanUp

    ' --- Your macro code goes here ---

CleanUp:
    Application.EnableEvents = True
    Application.Calculation = xlCalculationAutomatic
    Application.ScreenUpdating = True
End Sub
```
