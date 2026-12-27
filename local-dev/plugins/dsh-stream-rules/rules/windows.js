// Advise once after a failed Windows command. Never block execution.
export default [
  {
    phase: 'post',
    failedOnly: true,
    match: diagnostic => /InvalidEndOfLine|The token '&&' is not a valid statement separator/i.test(diagnostic),
    prompt: 'В Windows PowerShell 5.1 запускайте команды отдельно. Перед зависимым шагом проверяйте $LASTEXITCODE внешней программы.',
  },
  {
    phase: 'post',
    failedOnly: true,
    match: diagnostic => /\bTS(?:1149|1261)\b/.test(diagnostic),
    prompt: 'Проверьте регистр пути в импортах, рабочем каталоге и на диске. Для сборки Node.js используйте fs.realpathSync.native для корня проекта.',
  },
]
