-keepclassmembers class com.saathi.app.Bridge {
    public *;
}
-keepattributes JavascriptInterface

# The WebView bridge is reached by name from JavaScript, so keep the class and every
# member (the @JavascriptInterface methods above all else).
-keep class com.saathi.app.Bridge { *; }
-keepattributes *Annotation*
