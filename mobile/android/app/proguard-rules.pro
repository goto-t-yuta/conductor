# Keep kotlinx.serialization models
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt

# Keep RaTeX JNI bridge and serialization models
-keep class io.ratex.** { *; }
