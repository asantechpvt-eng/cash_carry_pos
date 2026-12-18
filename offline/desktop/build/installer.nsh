; Owner Dec 16: duplicate install (1.1.4 + 1.1.19 dono dikh rahe
; the) — ek hi app rehni chahye, purani entry saaf, data loss
; bilkul nahi.
;
; Cause: 1.1.4 tak assisted installer tha (custom folder / all
; users choice), 1.1.5 se one-click per-user. Dono ke uninstall
; entries alag hive (HKLM/HKCU) ya alag folder mein reh gaye, is
; liye Windows Apps list mein do entries dikhti hain.
;
; Fix: naya install hone ke baad purani doosri jagah wali entry
; ka uninstaller silent chalao aur stale registry entry saaf
; karo. DATA KABHI NAHI CHHEDNA: shop data
; %APPDATA%\CashCarryOfflinePOS mein hai, install folder se
; alag, aur deleteAppDataOnUninstall false hai — purana
; uninstaller sirf apni program files hatata hai, data, orders
; aur figures waisay ke waisay rehte hain.

!macro CleanupOldCashCarryInstall ROOT SUFFIX
  StrCpy $0 0
  cleanup_loop_${SUFFIX}:
    EnumRegKey $1 ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" cleanup_done_${SUFFIX}
    ReadRegStr $2 ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "DisplayName"
    StrCmp $2 "Cash & Carry Offline POS" 0 cleanup_next_${SUFFIX}
    ReadRegStr $3 ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "InstallLocation"
    ; Apni hi (nayi) entry ko haath nahi lagana.
    StrCmp $3 $INSTDIR cleanup_next_${SUFFIX}
    ReadRegStr $4 ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1" "UninstallString"
    StrCmp $4 "" cleanup_stale_${SUFFIX}
    StrCmp $3 "" 0 cleanup_run_${SUFFIX}
    ExecWait '$4 /S --updated'
    Goto cleanup_stale_${SUFFIX}
    cleanup_run_${SUFFIX}:
    ; _?= se uninstaller wahin ruk kar khatam hota hai, ExecWait
    ; asal completion tak wait karta hai.
    ExecWait '$4 /S --updated _?=$3'
    cleanup_stale_${SUFFIX}:
    ; Uninstaller ke baad bhi entry reh jaye to stale entry saaf.
    DeleteRegKey ${ROOT} "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    ; Key delete hone se enumeration shift hoti hai — index wahi
    ; rakho taake agli entry skip na ho.
    Goto cleanup_loop_${SUFFIX}
    cleanup_next_${SUFFIX}:
    IntOp $0 $0 + 1
    Goto cleanup_loop_${SUFFIX}
  cleanup_done_${SUFFIX}:
!macroend

!macro customInstall
  !insertmacro CleanupOldCashCarryInstall HKCU hkcu
  !insertmacro CleanupOldCashCarryInstall HKLM hklm
  ; Purana uninstaller same-name shortcuts hata sakta hai — naye
  ; install ki taraf dobara bana do, ek hi icon/entry rahegi.
  ; Owner Dec 18: shortcut blank icon dikha raha tha. Wajah: icon
  ; exe se liya jata tha aur shortcut usi waqt banta tha jab exe
  ; replace ho rahi thi, Windows blank icon cache kar leta tha.
  ; Ab icon alag icon.ico file se explicit hai (install folder
  ; mein ship hoti hai), purana shortcut pehle delete hota hai,
  ; aur shell ko icon refresh ka signal jata hai.
  SetShellVarContext current
  Delete "$DESKTOP\Cash & Carry Offline POS.lnk"
  CreateShortCut "$DESKTOP\Cash & Carry Offline POS.lnk" "$INSTDIR\Cash & Carry Offline POS.exe" "" "$INSTDIR\icon.ico" 0
  CreateDirectory "$SMPROGRAMS\Cash & Carry Offline POS"
  Delete "$SMPROGRAMS\Cash & Carry Offline POS\Cash & Carry Offline POS.lnk"
  CreateShortCut "$SMPROGRAMS\Cash & Carry Offline POS\Cash & Carry Offline POS.lnk" "$INSTDIR\Cash & Carry Offline POS.exe" "" "$INSTDIR\icon.ico" 0
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)' 
  ; Windows startup auto-launch (owner Dec 16): sign-in par POS
  ; khud khulay. Saved Main/Counter role app-data mein hai aur
  ; yahan bilkul nahi chheda jata, har computer apne role mein
  ; khulega. Purani disabled StartupApproved entry bhi saaf karo
  ; taake Task Manager ki purani OFF setting auto-launch na roke.
  SetShellVarContext current
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Cash & Carry Offline POS" '"$INSTDIR\Cash & Carry Offline POS.exe" --startup'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Cash & Carry Offline POS"
!macroend

; Owner Dec 16: uninstall -> reinstall par purani Counter setting
; reh jati thi, fresh install par pehli Main/Counter screen nahi
; aati thi. Asal uninstall par SIRF role setting saaf karo taake
; agli fresh install pehli screen se shuru ho. Shop data
; (%APPDATA%\CashCarryOfflinePOS\data, login, backup) kabhi nahi
; chhedna — main computer ka data bilkul safe rahega, Main choose
; karte hi wahi data khulega. Update (--updated) par role setting
; bhi nahi urti, warna har update par dobara poochta.
;
; Audit Dec 18: device-identity.json (counter deviceId) yahan
; KABHI delete nahi karna. Role file saaf honay se fresh install
; Main/Counter poochta hai, lekin pehchan wahi rehti hai — warna
; owner ka disconnect uninstall+reinstall se bypass ho jata tha
; aur computer naye counter ke tor par register ho jata tha.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    SetShellVarContext current
    Delete "$APPDATA\CashCarryOfflinePOS\offline-role.json"
    Delete "$APPDATA\CashCarryOfflinePOS\firewall-asked.json"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Cash & Carry Offline POS"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Cash & Carry Offline POS"
  ${endIf}
!macroend
