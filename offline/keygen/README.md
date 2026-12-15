# License keygen — owner only

Private key kabhi repo/app mein nahi. App mein sirf public verify
key hai (`offline/desktop/license.cjs`); keys offline verify hoti
hain, internet nahi chahiye.

## Owner usage (apne computer par, Node installed ho)

Private key file `asan-license-private.pem` ko is jagah rakhein:
`~/.asan-license/asan-license-private.pem`
(Windows: `C:\Users\<name>\.asan-license\asan-license-private.pem`)
— ya har command mein `--key <path>` dein. Is file ka backup
zaroor rakhein; ye kho gayi to nayi keys nahi banengi (naya pair =
app rebuild + purani keys band).

```bash
# 15 din trial key
node keygen.mjs trial --shop "Alkareem Cash and Carry"

# 1 month key
node keygen.mjs month --shop "Alkareem Cash and Carry"

# Ek hi computer ke liye band key (machine code POS renewal
# screen par dikhta hai)
node keygen.mjs month --shop "Shop Name" --machine XXXX-XXXX-XXXX-XXXX
```

Key client ko bhejein; client POS expiry screen par key paste
karke **Activate** dabaye. Data kabhi delete nahi hota — expiry
par sirf renewal screen aati hai, data/backup folder wahan se
khul sakta hai.

Bina key ke pehli dafa app 15 din trial chalti hai. Trial khatam
ya month khatam = renewal screen. Computer ki date peeche karne
par bhi renewal screen aati hai (date theek karne se khul jati
hai).
