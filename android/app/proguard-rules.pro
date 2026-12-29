# R8 rules of the release build. The youtubedl-android libraries ship none of their own, so everything
# they reach by name has to be listed here.

# Jackson reads annotations and generic types at run time, Kotlin reflection reads its metadata
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable
-keep class kotlin.Metadata { *; }

# The engine: yt-dlp, FFmpeg and the code that unpacks Python on the first start
-keep class com.yausername.youtubedl_android.** { *; }
-keep class com.yausername.youtubedl_common.** { *; }
-keep class com.yausername.ffmpeg.** { *; }

# The library turns JSON into objects with Jackson, which finds fields and constructors by reflection
-keep class com.fasterxml.jackson.** { *; }
# Desktop Java classes Jackson only uses when they are there
-dontwarn java.beans.**
-dontwarn org.w3c.dom.bootstrap.**

# Unzipping: commons-compress creates its extra field classes by reflection
-keep class org.apache.commons.compress.archivers.zip.** { *; }
# Optional codecs that are not part of the app
-dontwarn org.apache.commons.compress.**
-dontwarn org.tukaani.xz.**

# Part of Android, listed so that a bundled copy would not be renamed either
-keep class org.json.** { *; }
