---
layout: single
title: "VBA Notes"
classes: wide
excerpt: "Excel & Outlook automation snippets, setup patterns, and working macros."
feature_row:
  - title: "Email Macro"
    excerpt: "Loops through a spreadsheet row range and drafts Outlook emails with attachments."
    url: "/vba/2026/12/28/email-macro"
    btn_label: "View Macro"
    btn_class: "btn--primary"
  - title: "Setup Checklist"
    excerpt: "Core boilerplate every module should have before running heavy loops."
    url: "#quick-setup-checklist"
    btn_label: "Jump Down"
    btn_class: "btn--info"
---

{% include feature_row %}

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
