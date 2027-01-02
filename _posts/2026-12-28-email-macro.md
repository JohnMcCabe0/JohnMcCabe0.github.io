---
layout: single
title: "Email Macro"
date: 2026-12-28
classes: wide
categories: [Excel]
permalink: /vba/2026/12/28/email-macro
excerpt: "Drafts Outlook emails with attachments automatically from a spreadsheet row range."
---


[← Back to VBA Notes](/vba-notes)

Sends multiple Outlook emails with attachments from the **`Mail and Macro`** sheet by looping through rows 2 to 8, then switches back to **`Update as needed`**.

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
