---
layout: page
title: VBA Notes
---

A collection of useful Excel VBA snippets, patterns, and notes.

## Quick Setup Checklist
* Always put `Option Explicit` at the top of every module to catch typos in variable names.
* Turn off screen updating and automatic calculation during heavy loops to speed up macros.

## Handy Boilerplate
```vba
Sub FastMacroTemplate()
    Application.ScreenUpdating = False
    Application.Calculation = xlCalculationManual

    ' Your code here

    Application.Calculation = xlCalculationAutomatic
    Application.ScreenUpdating = True
End Sub
