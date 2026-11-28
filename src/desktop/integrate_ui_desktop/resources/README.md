# Desktop app resources

- `integrate-logo.png` - the INTEGRATE logo (107x100 px). Window and taskbar icon of the desktop app (`app.py`).
- `integrate-ui.ico` - the same logo as a Windows icon (16 to 256 px): the installer, its shortcuts and the
  uninstall entry (`src/desktop/packaging/windows/integrate-ui.iss`).

Regenerate the `.ico` from the PNG (from the repository root; pads to a transparent square, LANCZOS resize):

```bash
uv run python -c "from PIL import Image; r='src/desktop/integrate_ui_desktop/resources/'; i=Image.open(r+'integrate-logo.png').convert('RGBA'); n=max(i.size); c=Image.new('RGBA',(n,n)); c.paste(i,((n-i.width)//2,(n-i.height)//2)); f=[c.resize((s,s),Image.LANCZOS) for s in (256,128,64,48,32,24,16)]; f[0].save(r+'integrate-ui.ico',append_images=f[1:],sizes=[x.size for x in f])"
```

The source is small, so the 128 and 256 px sizes are upscaled and look soft; a logo PNG of 256 px or more (or an
SVG) would give a sharp icon.
