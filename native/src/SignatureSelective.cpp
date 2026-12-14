#include "candles/signature/SignatureSelective.hpp"

namespace candles::signature {

template class SignatureSelective<ReferencePrecision>;
template class SignatureSelective<EmbeddedFloat32>;

} // namespace candles::signature
