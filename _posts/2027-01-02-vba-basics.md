---
layout: single
title: "VBA Basics"
date: 2026-12-28
classes: wide
categories: [VBA]
permalink: /vba/2027/01/02/vba-basics
excerpt: "What's a VBA?"
---

[← Back to VBA Notes](/vba-notes)

## What is VBA?

VBA stands for Visual Basic for Applications. It's a simple language that allows you to automate various tasks. Use cases include Excel files, Word documents—anything you do that is a repetitive task, ask yourself: why not make it a macro?

And what is a macro? A macro is a sequence of recorded or written instructions that automates a repetitive task. It's a guide for the code.

---

### Sub (Subroutine)

You'll see `Sub` used a lot. A sub—also known as a subroutine or sub procedure—is a block of code that performs a specific task without returning a value. Think of it as code that *does* something: formats a sheet, moves data, or sends an email.

### Function

A `Function` is a block of code that calculates something and hands back a result. You can even type it straight into an Excel cell just like a built-in formula, e.g., `=YourFunction(A1)`.

### Comments (`'`)

Any line that starts with a single apostrophe (`'`) turns green in the editor and is completely ignored by Excel. It's just a sticky note for future-you (or whoever inherits your spreadsheet) explaining why a chunk of code is there. Also a great place to insert jokes.

### Range vs. Cells

Both of these point to spots on your spreadsheet—they just use different GPS coordinates.

- `Range("A1")` uses the classic Excel address you already know. Great for fixed spots or big blocks of data, like `Range("A1:D10")`.
- `Cells(row, column)` uses numbers instead of letters—so `Cells(1, 1)` is `A1`, and `Cells(5, 2)` is `B5`. It looks weirder at first, but it's a lifesaver when your code needs to step down through rows one by one.

### Variables (`Dim`)

Think of a variable as a labelled storage box. Instead of typing the same thing over and over, you stick a value inside a box and give it a name using `Dim` (short for *Dimension*).

You just tell Excel what's going in the box:

- `Long` — whole numbers
- `Double` — decimals
- `String` — text
- `Boolean` — `True` or `False`

*Example:*

```vba
Sub SayHello()
    Dim UserName As String
    UserName = "John"
    MsgBox "Hello, " & UserName
End Sub
```

### If / Then / Else

This is how your code makes decisions—just like an Excel `IF()` formula, only easier to read. If something is true, do one thing; otherwise, do something else.

*Example:*
```vba
    If Range("A1").Value > 100 Then
        MsgBox "Big number!"
    Else
        MsgBox "Small number."
    End If
```
### Loops (`For ... Next`)

The whole point of VBA is letting Excel do the boring, repetitive stuff for you. A loop tells Excel to run the same chunk of code over and over until it hits the finish line.

*Example:*
```vba
    For i = 1 To 10
        Cells(i, 1).Value = "Row " & i
    Next i
```
Here, `i` is just a counter that ticks up from 1 to 10—so Excel fills `A1` through `A10` in a blink.
