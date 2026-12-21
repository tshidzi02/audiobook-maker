@echo off
title My Audiobook - put it online
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-firebase.ps1"
