---
layout: single
title: "Email Macro"
date: 2026-12-28
classes: wide
categories: [VBA]
permalink: /vba/2026/12/28/email-macro
excerpt: "Drafts Outlook emails with attachments automatically from a spreadsheet row range."
---


[← Back to VBA Notes](/vba-notes)

Sends multiple Outlook emails with attachments from the **`Mail and Macro`** sheet by looping through rows 2 to 8, then switches back to **`Update as needed`**.

See example:
[Email_Macro_Example.xlsm](https://github.com/user-attachments/files/37092199/Email_Macro_Example.xlsm)


## How to Use / Caveats

A few things to know before pasting this in and hitting run:

* **Sheet names are hardcoded.** You need a tab called `Mail and Macro` for the data and another called `Update as needed` (where it drops you back when it's done). Change those names in the code if yours are different, or Excel will complain.
* **Classic desktop Outlook only.** This uses late binding (`CreateObject("Outlook.Application")`), so you don't need to tick anything under *Tools → References*. It does, however, need the classic Outlook desktop app installed—it won't play nice with Outlook on the web or the "New Outlook" app - I'll look at fixing that.
* **Rows 2–8 are hardcoded.** Adjust `For i = 2 To 8` to match your sheet, or swap it for `For i = 2 To Cells(Rows.Count, "A").End(xlUp).Row` if you want it to find the last row itself.
* **It drafts, it doesn't send.** `objMail.Display` opens each email so you can sanity-check it first. Swap `.Display` for `.Send` only if you trust yourself completely (Brave)

### What are the File Paths for?

The macro separates **attachment filenames** (Column `E`) from the **folders where those files live** (Column `F`). 

Instead of forcing you to paste the full path for every single file (like `C:\Reports\2026\Q4\Report.pdf`), you just list the filenames in `E` and give the macro a list of folders to search in `F`:

1. It takes the first filename from **Column E** (e.g., `Summary.xlsx`).
2. It checks the first folder in **Column F** (`C:\Reports\2026\Q4\Summary.xlsx`).
3. If the file isn't there, it moves on to the next folder (`C:\Reports\Shared\Summary.xlsx`).
4. As soon as it finds a match, it attaches the file and stops searching for that one, then moves on to the next filename.

This is handy if your attachments are scattered across a few standard folders (e.g., a monthly report folder and a shared templates folder), or if you reuse the same sheet every month and only want to change the folder path once instead of editing every filename.

### Known Quirks
* **CCs end up in the "To" field.** Calling `mailRecipients.Add` without a recipient type leaves them as regular `To` recipients. If you actually want them in CC, set `.Type = 2` on the added recipient (or just use `objMail.CC`).
* **File paths:** The table mentions columns `F – M`, though the code above currently only reads `F` (expecting comma-separated folder paths inside that cell).
* **Watch your commas and backslashes.** There's no `Trim()` in here, so a stray space after a comma (`file1.pdf, file2.pdf`) or a trailing `\` on a folder path will stop `Dir()` from matching the file.
* **Missing files fail silently.** If an attachment isn't found in the listed paths, the macro just skips it without flagging anything—worth eyeballing the drafts before sending.

## Sheet Column Layout

| Column | Content |
| :--- | :--- |
| **A** | Subject |
| **B** | Recipients (comma-separated) |
| **C** | CC (comma-separated) |
| **D** | Email Body Text |
| **E** | Attachments (comma-separated filenames) |
| **F – M** | File Paths |
| **N+** | Additional Attachments |

## VBA Code

```vba
Sub SendEmailsOtherSheet()
    ' Select Correct Sheet - make sure your sheet looks like this!
    Sheets("Mail and Macro").Select
    
    ' Create Outlook instance, important for the email part
    Set objOutlook = CreateObject("Outlook.Application")
    
    ' Loop through each row
    For i = 2 To 8
        ' Get email details from cells
        subject = Cells(i, "A").Value
        recipients = Cells(i, "B").Value
        emailText = Cells(i, "D").Value
        attachments = Split(Cells(i, "E").Value, ",")
        attachmentPaths = Split(Cells(i, "F").Value, ",")
        
        ' Create new email
        Set objMail = objOutlook.CreateItem(0)
        
        ' Add subject
        objMail.subject = subject
        
        ' Add recipients
        Set mailRecipients = objMail.recipients
        For Each recipient In Split(recipients, ",")
            mailRecipients.Add recipient
        Next recipient
        
        ' Add CC recipients as regular recipients
        ccRecipientsList = Split(Cells(i, "C").Value, ",")
        For Each ccRecipient In ccRecipientsList
            mailRecipients.Add ccRecipient
        Next ccRecipient
        
        ' Add email text
        objMail.Body = emailText
        
        ' Add attachments
        For j = 0 To UBound(attachments)
            attachmentFound = False
            For k = 0 To UBound(attachmentPaths)
                For Each attachmentPath In Split(attachmentPaths(k), ",")
                    If Dir(attachmentPath & "\" & attachments(j)) <> "" Then
                        objMail.attachments.Add attachmentPath & "\" & attachments(j)
                        attachmentFound = True
                        Exit For
                    End If
                Next attachmentPath
                If attachmentFound Then Exit For
            Next k
        Next j
        
        ' Display email
        objMail.Display
    Next i
    
    ' Clean up
    Set objMail = Nothing
    Set objOutlook = Nothing
    
    ' So you're not left on the wrong sheet
    Sheets("Update as needed").Select
End Sub
```
